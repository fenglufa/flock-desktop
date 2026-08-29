# Flock

**Flock：人和 Agent 一起结伴工作。**

Flock 是一个**本机优先**的人机 Agent 协作工作台。当前仓库交付 **阶段 A：Flock Desktop Runtime** —— 一个基于 **Tauri 2** 的桌面外壳，内置 DeepSeek Harness（DSH）作为本机执行引擎。

## 阶段 A 是什么

阶段 A 的目标：**干净机器安装后，双击即可用官方 DSH Web**，外壳负责整个 Runtime 生命周期。进程模型为全量 Flock 品牌化实现，不依赖任何第三方桌面工程。

阶段 A 能力：

- **开箱即用** —— 打包后的应用内置 Node.js 运行时与钉版 `@deepseek-ai/dsh`，最终用户无需安装 Node / npm / CLI。
- **本地优先** —— 后端只绑定 `127.0.0.1`，不暴露端口；`DSH_HOME` 指向 Flock 独立目录，不污染全局配置。
- **崩溃自愈** —— 监视 `dsh web` 进程，崩溃自动重启 + 指数退避；连续失败进入 **Degraded**（需要用户点击重试）。
- **单实例** —— 重复打开只聚焦已有窗口，不拉起第二套 Runtime。
- **系统托盘** —— 关闭窗口隐藏到托盘（不杀 Runtime）；托盘「退出」杀干净子进程树。
- **API Key 引导** —— 首启引导输入 DeepSeek API Key，存入**本机系统钥匙串**（macOS Keychain / Windows 凭据管理器），不上传。
- **日志可查** —— stdout/stderr 落盘到 Flock `logs/`，可点击「打开日志目录」定位。
- **原生菜单** —— 缩放、重新加载、开发者工具、打开日志目录。
- **`runtime.json`** —— 就绪时写入 `{ dsh_port, dsh_base, dsh_version, started_at, pid }`，为阶段 B（Flock UI + Server）预留钩子。

## 下载 / 平台

- **macOS**：`.dmg` / `.app.zip`
- **Windows**：NSIS `.exe` / WiX `.msi`

（阶段 A 尚未签名公证；发布质量目标的签名公证见 PRD §13.5。）

### macOS 说明（Gatekeeper）

阶段 A 未使用 Apple 开发者证书签名，首次打开可能被 Gatekeeper 拦截。解决办法：

1. 右键点击应用 → **打开** → 在对话框中再次点击 **打开**；或
2. 终端执行：`xattr -cr "/Applications/Flock.app"`

## 启动与构建

> 构建需要本机已安装 **Rust** 与 **Node.js 20+**。最终用户不需要这些。

### 开发模式（日常迭代，免打包安装）

1. 安装依赖：

```sh
npm install
```

2. 启动开发版：

```sh
npm run dev        # = `tauri dev`：起 vite(1420) + 编译 Rust + 打开窗口 + 拉起 DSH
```

- **改前端**（`ui/src/**`）：vite 热更新，**保存即生效**，无需 `build`、无需重启。
- **改后端**（`plugins/flock-app`、`plugins/flock-runtime`）：改完运行
  ```sh
  bash scripts/dev-restart-dsh.sh
  ```
  它把后端插件同步到用户 DSH profile 并重启 DSH；因 `tauri dev` 只在启动时拉一次 DSH，最稳的做法是 Ctrl+C 停掉 `npm run dev` 再重跑。
- 首次启动会从 `resources/runtime/flock-profile` 创建用户 DSH profile（`~/Library/Application Support/Flock/dsh-home/profiles/flock`）。
- 完整流程见 `docs/开发测试指南·tauri-dev.md`。

### 打包（发布 / 安装包）

1. 打包自包含 Runtime（把 node + 钉版 `@deepseek-ai/dsh` 装进 `resources/runtime`）：

```sh
./scripts/bundle-runtime.sh
```

如需离线复用本机已装的 dsh：`DSH_NODE_MODULES=/path/to/node_modules ./scripts/bundle-runtime.sh`。

2. 构建安装包：

```sh
npm run build        # `tauri build` → src-tauri/target/release/bundle/
```

产物：macOS `Flock.app` + `*.dmg`；Windows NSIS `.exe` / WiX `.msi`。

Windows（Git Bash）手动打包 runtime：

```sh
mkdir -p resources/runtime
cp "$(node -e 'process.stdout.write(process.execPath)')" resources/runtime/node.exe
mkdir -p resources/runtime/dsh && cd resources/runtime/dsh
npm init -y && npm install "$(cat ../../scripts/pin-dsh-version.txt)" && cd ../../..
```

## 后端启动流程

1. `dsh_sidecar.rs` 按优先级解析后端命令：`DSH_BIN` → 内置 `resources/runtime`（`node` + `dsh`）→（仅 debug）PATH 上的 `dsh`。
2. 绑定空闲 loopback 端口，执行 `dsh web --host 127.0.0.1 --port <port>`。
3. 轮询端口直到服务可连接，发出 `runtime://ready` 事件；Splash 随之跳转官方 DSH Web。
4. 崩溃时事件驱动自动重启 + 指数退避；连续 5 次失败进入 `Degraded`，等待用户点击重试。

关闭窗口隐藏到托盘；托盘「退出」或菜单「退出」会停止 Runtime 并退出应用。

## 重置用户数据（清空会话 / 重新开始）

当会话数据异常（如 `id collision`、状态混乱）想"全新开始"时，快速清空用户数据并保留配置：

```sh
bash scripts/reset-user-data.sh
```

脚本会**删除**（重置后从空开始）：

- `flock.sqlite`（会话列表与消息历史）
- `$DSH_HOME/sessions`（各会话的 DSH 持久化日志——`id collision` 的来源）
- `logs/`、`runtime.json`、`workspace/*`

**保留**（不会删）：`$DSH_HOME/.credentials.yaml`（DeepSeek API Key，删了 DSH 拒绝启动）与 `$DSH_HOME/profiles/flock`（flock 插件配置）。执行前需输入 `y` 确认。

之后重新开始：

```sh
npm run dev
```

## 项目结构

```
src-tauri/              Tauri v2 应用（Rust）
  src/main.rs           极简入口
  src/lib.rs            托盘 / 菜单 / 单实例 / 窗口事件 / 装配
  src/state.rs          共享状态
  src/paths.rs          资源与用户数据目录
  src/ports.rs          loopback 端口分配
  src/credentials.rs    API Key（系统钥匙串）
  src/dsh_sidecar.rs    `dsh web` 子进程（解析 / 启动 / 探活 / 终止 / 日志）
  src/supervisor.rs     状态机（启动 / 重启 / 熔断 / 停止）
  src/commands.rs       Tauri 命令（runtime_status / retry / set_api_key / …）
ui-splash/              启动页（纯静态，无打包器）
scripts/                bundle-runtime.sh / gen-icon.py / pin-dsh-version.txt / dev-restart-dsh.sh / reset-user-data.sh
resources/runtime/      构建产物（node + dsh，不进 git）
```

## 参考与致谢

底层执行引擎为官方 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`@deepseek-ai/dsh`）；桌面外壳基于 [Tauri](https://tauri.app/)。
