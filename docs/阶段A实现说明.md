# Flock 阶段 A 实施说明

**文档版本：** v1.0  
**关联文档：** `Flock产品需求文档.md`、`阶段A接口与伪代码.md`  
**状态：** Flock 阶段 A（本机 Runtime 桌面壳）已实现并完成基础测试  
**配套代码：** 见仓库 `main` 分支提交历史（`git log --oneline`）

---

## 1. 目标回顾

阶段 A 交付「本机 Runtime 桌面壳」：干净机器**安装即用**官方 DSH Web，外壳负责 Runtime 生命周期。本说明记录我们从零到落地的**实现方式、决策、遇到并解决的问题**，供后续阶段 B/C 与维护参考。

对应 PRD §7 阶段 A 需求：

| ID | 需求 | 状态 |
|----|------|------|
| A-1 | Tauri 2 桌面应用（macOS/Windows） | ✅ |
| A-2 | 捆绑 Node + 钉版 `@deepseek-ai/dsh`，用户无需装 Node | ✅ |
| A-3 | 自动选 127.0.0.1 空闲端口，启动 `dsh web` | ✅ |
| A-4 | 探活成功后 WebView 加载官方 UI | ✅ |
| A-5 | 单实例；关窗进托盘；托盘退出杀进程树 | ✅ |
| A-6 | 崩溃自动重启 + 连续失败熔断（Degraded + 重试） | ✅ |
| A-7 | 启动中/失败 Splash；日志目录可打开 | ✅ |
| A-8 | 首启 API Key 引导（写入本机，不上传） | ✅ |
| A-9 | 开发模式可用 `DSH_BIN` / PATH 上的 dsh | ✅ |
| A-10 | 写入 `runtime.json`（port 等）供阶段 B | ✅ |
| A-11 | 菜单：Reload、DevTools、检查日志 | ✅ |
| A-12 | 应用内自动更新 | 后置（A 未做，靠 Release 安装包） |

---

## 2. 整体架构

```text
Flock.app (Tauri 2)
├── Supervisor（Rust）
│   └── DSH Sidecar → 127.0.0.1:<dsh_port>   (dsh web 进程)
└── WebView
    ├── Splash（启动/失败/Key 引导）
    └── Ready 后 → 官方 dsh web UI
```

- **薄壳设计**：参考 `xingj404-lab/dsh-desktop` 的进程模型但**读懂后重写**、全量 Flock 品牌化，不 fork 任何厚发行版（PRD §8.4、§10）。
- **不改 dsh 上游**：只通过 CLI 参数、环境变量、配置使用官方 `@deepseek-ai/dsh`。
- **锁版本**：`scripts/pin-dsh-version.txt` 固定 `0.1.1-rc.2`，保证可复现。

---

## 3. 目录结构

```text
flock-desktop/
├── src-tauri/
│   ├── src/
│   │   ├── main.rs           # 薄入口
│   │   ├── lib.rs            # 托盘/菜单/单实例/窗口事件/setup/装配
│   │   ├── state.rs          # 共享状态 (AppState)
│   │   ├── paths.rs          # 资源与用户数据目录 + runtime.json 读写
│   │   ├── ports.rs          # loopback 端口分配
│   │   ├── credentials.rs    # API Key（keyring + 进程 env 镜射）
│   │   ├── dsh_sidecar.rs    # dsh web 子进程（resolve/spawn/probe/kill/日志）
│   │   ├── supervisor.rs     # 状态机（启动/重启/熔断/停止）
│   │   └── commands.rs       # Tauri 命令（runtime_status/retry/set_api_key/...）
│   ├── tauri.conf.json
│   └── icons/                # Flock 全套图标（scripts/gen-icon.py 生成）
├── resources/runtime/        # 构建产物（node + dsh），不进 git
│   ├── node                 # 捆绑的 Node 二进制
│   ├── dsh/                 # @deepseek-ai/dsh 及其依赖（扁平 node_modules）
│   └── pin-dsh-version.txt
├── ui-splash/                # 静态 Splash（index.html / main.js / styles.css）
├── scripts/
│   ├── bundle-runtime.sh     # 打包自包含 runtime
│   ├── pin-dsh-version.txt   # 钉版本锚点
│   ├── gen-icon.py           # 生成 Flock 图标源 PNG
│   ├── macos-smoke.sh        # macOS 安装后冒烟
│   └── windows-smoke.ps1     # Windows 冒烟
└── .github/workflows/release.yml  # macOS/Windows 打包 + 冒烟 CI
```

---

## 4. 分模块实现要点

### 4.1 壳基础（lib.rs / state.rs）
- Tauri 2 Builder，插件：`single-instance`、`dialog`、`window-state`。
- **单实例**：`tauri_plugin_single_instance`，第二实例聚焦已有窗口（A-5，xingj404 无此能力，dsh-desktop 没有）。
- **关窗隐藏**：`WindowEvent::CloseRequested` → `prevent_close` + `window.hide()`（不杀 Runtime）。
- **托盘退出**：`supervisor.stop()` + `app.exit(0)`，确保杀进程树。
- **菜单**：缩放、Reload、DevTools、打开日志目录（A-11）。
- `AppState` 持 `supervisor`（`Mutex<Option<Supervisor>>`）、`shutting_down`、`zoom`、`tray`。

### 4.2 路径与数据目录（paths.rs）
- 默认 Tauri `app_data_dir` 以 bundle identifier 命名（`com.flock.desktop`）；PRD §9.3 要求人类可读 `Flock` —— 取 `app_data_dir` 的**父目录 + "Flock"**，最终落在：
  - macOS：`~/Library/Application Support/Flock/`
  - Windows：`%APPDATA%\Flock\`
- 内部目录：`dsh-home/`、`logs/`、`workspace/`、`runtime.json`。
- `runtime.json` 原子写（临时文件 + rename），Ready 时写入 `{dsh_port,dsh_base,dsh_version,started_at,pid}`，Stopped/退出时清除（A-10，阶段 B 钩子）。

### 4.3 端口分配（ports.rs）
- `allocate_loopback_port()`：`TcpListener::bind(("127.0.0.1", 0))` 取系统分配端口后释放，供子进程绑定（A-3）。
- 严格仅 loopback，禁止 `0.0.0.0`（QA-A7）。
- 注：`--port 0` 由 dsh 自选端口 + 解析就绪日志是更严谨的方案（消除 TOCTOU，PRD 附件 §5），但父分配端口已够用，保持现状。

### 4.4 DSH 命令解析与启动（dsh_sidecar.rs）
- 命令优先级：`DSH_BIN` → 捆绑 `resources/runtime` →（仅 debug）PATH 上的 `dsh`（A-9）。
- spawn 命令：`dsh web --host 127.0.0.1 --port <port> --no-open`。
  - `--no-open`：**封装桌面应用，不让 dsh 额外用系统浏览器打开**（官方 `dsh web --help` 提供的参数）。
- 环境：
  - `DSH_HOME` = `Flock/dsh-home`（隔离，避免污染用户 `~/.dsh` / 全局配置，PRD §9.2/9.3）。
  - `DEEPSEEK_API_KEY`（见 §5.3 key 注入）。
  - cwd 固定到 `Flock/workspace/`（session 分组可预期）。
- stdout/stderr **落盘**到 `Flock/logs/dsh-*.log`（A-7；xingj404 只有内存 tail，做了增强）。
- 探活：`probe_until_ready`: child 退出/超时检测 + TCP `127.0.0.1:port` 轮询（45s 超时 / 150ms 间隔），对齐附件 §7.4。
- 终止：Unix `SIGTERM→SIGKILL`；Windows `taskkill /T /F` 杀进程树（QA-A6）。吸收 xingj404 的 Windows verbatim path / `D:` 驱动器相对路径等踩坑修复。

### 4.5 Supervisor 状态机（supervisor.rs）
- 阶段：`Idle → Starting → Ready ⇄（崩溃）Starting → Degraded → Stopping`（附件 §8.3）。
- 自动重启 + 指数退避（1s → 上限 30s），**连续 5 次失败熔断**进 `Degraded`，用户点重试清零再启（A-6，xingj404 无熔断，dsh-desktop 没有）。
- 单 worker 循环（align xingj404 `start_watchdog`），`stopping` AtomicBool + 共享 PID 使 stop 可打断变阻塞的 probe。
- 事件：`runtime://status` / `runtime://ready` / `runtime://error`（附件 §3.2）；Ready 时写 `runtime.json` + 广播跳转 URL。
- `status()` 供 `runtime_status` 命令同步读。

### 4.6 Splash（ui-splash/，纯静态无打包器）
- 监听 `runtime://status/ready/error` + 轮询 `runtime_status` 作 race 守卫。
- Ready → `location.replace(url)` 跳官方 dsh web。
- Degraded/错误 → 显示「重试 / 退出」。
- 无 Key → 显示 API Key 向导（A-8），提交调 `set_api_key`。

### 4.7 命令层（commands.rs）
- `runtime_status`：返回当前状态。
- `retry_start`：Degraded 重试。
- `set_api_key`：保存 key（keyring + env 镜射）并触发启动。
- `open_log_dir`：打开日志目录（A-11/QA-A8）。
- `quit_app`：stop + exit。

---

## 5. 关键实现决策与踩坑记录

> 这一节记录我们在实际开发/测试中遇到的真实问题与解法，是本文档最有价值的部分。

### 5.1 runtime 体积问题（1.5G → 393M）
**现象**：初始 `bundle-runtime.sh` 用 `ditto "$(npm root -g)"` 复制**整个 npm 全局目录**到 `resources/runtime`，体积高达 **1.5G**。

**根因**：全局目录里除了 dsh，还并行装着 `openclaw`(477M)、`@anthropic-ai/claude-code`(204M)、`@deveco`(118M)、`@mimo-ai`(86M)、`hermes-web-ui`(174M) 等与 dsh 无关的 CLI —— 复制全局把这些全带进来了。

**解法**：改回 `npm install`（同 dsh-desktop），只装 dsh 声明依赖。但单次 `npm install` 会在**依赖树解析阶段挂起**。

### 5.2 npm install 挂起的根因与两步安装法
**现象**：`npm install @deepseek-ai/dsh@0.1.1-rc.2`（默认严格 peer 解析）在执行后卡死：所有 metadata `GET 200` 秒回，但**永远不下载 tarball（`.tgz`）**；换源、换代理、换 cache 目录都无效 —— 它是**本地依赖树/peer 解析挂死**，不是网络问题。

**解法（关键，两步安装）**：
```sh
# 第 1 步：--legacy-peer-deps 绕过 arborist 的 peer 解析挂起 → ~9s 装完 431 包
npm install @deepseek-ai/dsh@0.1.1-rc.2 --legacy-peer-deps ...
# 第 2 步：再严格安装一次，补齐 legacy 跳过的 ~25 个 peer → ~2s，dsh 才能跑
npm install @deepseek-ai/dsh@0.1.1-rc.2 ...
```
最终 `node node_modules/.../bin.js --version` 输出 `0.1.1-rc.2`，体积 **393M**（Node 114M + dsh 279M，dmg 压缩后约 89M）。

**参考**：`bundle-runtime.sh` 顶部注释记录了此根因。

### 5.3 API Key 注入不生效 → env 镜射双保险
**现象**：Flock splash 输入 key 保存后，跳转到 dsh web 仍弹出"输入 API Key"窗口。

**根因定位（决定性实测）**：
- 直接给 dsh 子进程注入 `DEEPSEEK_API_KEY` env → dsh web **3s ready、无 key 弹窗**，证明 env 机制有效。
- 而 Flock 的 supervisor 是靠 `load_api_key()`（keyring 读回）来注入的；keyring 在**钥匙串被锁/无授权**时会返回 None（即使刚写入成功）→ 注入失败 → dsh 没 key → 弹窗。

**解法（双保险）**：
- `save_api_key` 写 keyring 的同时用 `std::env::set_var("DEEPSEEK_API_KEY", key)` **镜射到 Flock 进程自身 env**。
- `load_api_key()` **优先进程 env**，失败再退 keyring。
- `lib.rs` setup 时调用 `restore_env_from_keyring()`：app 每次重启是新进程（env 未镜射），从 keyring 恢复镜射。
- 结果：dsh 子进程一定能收到 `DEEPSEEK_API_KEY`，**不再依赖 keyring 读回稳定性**。

### 5.4 用户目录 `.dsh` 的出现（隔离验证）
**现象**：用户根目录出现 `~/.dsh`，疑为 Flock 产生导致数据混乱。

**排查结论**：
- dsh 生态统一走 `resolveDshHome()`（读 `$DSH_HOME` env），无硬编码 `~/.dsh` 的路径。
- 实测设 `DSH_HOME=/tmp/xxx` 启动 dsh → 数据全写 `/tmp/xxx`，`~/.dsh` **不被碰**。
- Flock 的 `dsh-home/` 在持续写入（sessions/settings.yaml 等），证明当前版本隔离生效；`~/.dsh` 是早期测试/旧版本的历史遗留，修改时间早于 Flock 数据目录。
- 用户删掉 `~/.dsh` 后重装，**不再生成**。

### 5.5 自动打开浏览器 → `--no-open`
**现象**：dsh web 启动默认用系统浏览器打开 UI，但 Flock 已封装窗口，无需外部浏览器。
**解法**：spawn 命令加官方参数 `--no-open`（见 `dsh web --help`）。

### 5.6 keyring 在无 GUI 会话的限制
- macOS keyring 在**非 app / 无钥匙串授权会话**（如 CI、终端直跑）可能写成功但读回 None。测试中 `save_load_round_trips` 遇到此情况会**优雅跳过**而非误报失败。
- 真实 GUI 用户会话（Finder 双击运行 app）下 keyring 正常。

---

## 6. 测试与验证方式

### 6.1 工程级单元测试（`cargo test`，12 项全绿）
- `paths`：`runtime.json` 往返、`Flock` 目录推导。
- `ports`：端口分配、不重复。
- `credentials`：keyring 往返（支持受限环境跳过）、**env 镜射**（环境无关）。
- `dsh_sidecar`：LaunchCommand 构造、探活超时/就绪/子进程退出检测。

### 6.2 构建与打包
```sh
# 打包自包含 runtime（node + dsh 0.1.1-rc.2）
./scripts/bundle-runtime.sh          # 默认 registry: npmmirror；可 NPM_REGISTRY= 覆盖

# 构建安装包
npm install
npm run build                        # macOS: Flock.app + .dmg；Windows: exe/msi
```
产物：`src-tauri/target/release/bundle/`，dmg 约 89M。

### 6.3 冒烟与手动验收
- CI：`.github/workflows/release.yml`（macOS/Windows 打包 + `macos-smoke.sh`/`windows-smoke.ps1` 安装后仅监听 loopback + 运行时可用 + 退出无残留）。
- 手动对照 PRD §12.1（QA-A1~A8）：干净机安装、首启 Key、最短对话、杀进程自愈、单实例、托盘无残留、仅 loopback、日志可查。

---

## 7. 已知事项与后续建议

- **A-12 应用内自动更新**：阶段 A 未做，靠 Release 安装包；后续可接 `tauri-plugin-updater`。
- **Windows 冒烟 / Windows 签名**：需在 Windows 机或 CI 上验证；发布签名/公证是质量目标（PRD §13.5）。
- **Linux**：阶段 A 后置。
- **`--port 0` 自选端口**：父进程分配端口存在极小 TOCTOU（附件 §5 已注明可接受）；如需更严可改为 `--port 0` + 解析就绪日志。
- **dmg 体积**：当前约 89M（解压后约 400M）。后续可评估裁剪 dsh 中非必要的开发文件进一步瘦身。

---
本说明随阶段 A 代码同步更新。阶段 B（Flock UI + Server + 1:1 + 频道最小集）实现时，`runtime.json` 已就绪作为桥接。
