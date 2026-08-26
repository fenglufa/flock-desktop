# Flock 产品需求文档（PRD）

**文档版本：** v1.0  
**产品暂用名：** Flock（试用）  
**状态：** 可交付开发启动  
**范围说明：** 本文覆盖产品全貌与分阶段交付；**开发团队应首先落地「阶段 A」**，B/C 作为后续里程碑约束设计，避免返工。

---

## 1. 文档目的与读者

| 读者 | 用途 |
|------|------|
| 研发 | 架构、阶段 A 实现边界、对照 xingj404 的工程清单 |
| 设计 | 信息架构、双模式（1:1 / 频道）、关键状态 |
| 产品/创始人 | 范围、非目标、验收标准 |
| 测试 | 阶段 A 冒烟与验收用例 |

**一句话产品：**  
Flock 是以 **DeepSeek Harness（DSH）为本机执行引擎** 的 **人与 Agent 协作工作台**：Agent 与人同为一级公民；支持 ChatGPT 式 1:1，也支持频道内多人多 Agent 共事；并具备看板与知识库能力。

---

## 2. 背景与问题

### 2.1 市场与痛点

- 国内热门产品（如 WorkBuddy 类）仍偏 **「一人 vs 单个/多个 Agent」对话**，缺少稳定的 **「人 + Agent 团队」工作场域**。
- 开发者向的 DSH 能力强，但对普通用户 **环境安装不友好**。
- 已有大量社区 DSH Desktop，多是 **官方 Web 的安装壳**，不是「协作产品」。

### 2.2 机会

- 保留 1:1，降低认知负担。
- 用 **频道 + 成员（人/Agent）+ 看板 + 知识库** 形成可长期使用的工作系统。
- 用 **桌面壳托管本机 DSH**，消除环境门槛。

---

## 3. 产品定位

| 维度 | 定义 |
|------|------|
| **品类** | 本机优先的 Agent 协作工作台（桌面为主） |
| **核心差异** | Agent **一级公民**；频道内人机同事协作；DSH 为执行层而非产品 UI 本身 |
| **非定位** | 不是又一个「DSH 官方 Web 安装器」；不是纯云端多人 SaaS（可后做） |
| **品牌暂用名** | **Flock**（群、结伴行动；人与 Agent 成群协作） |

**对外一句话（试用）：**  
> Flock：人和 Agent 一起结伴工作。

**Tagline 备选：**  
- 「人与 Agent，同一队伍。」  
- 「对话、频道、看板，一个本机工作台。」

---

## 4. 目标与非目标

### 4.1 目标

1. 普通用户 **安装即用** 本机 Agent 能力（不手装 Node/pnpm）。  
2. 支持 **1:1** 与 **频道协作** 两套主路径。  
3. Agent 可被创建、入频道、派活、出现在看板与时间线中。  
4. 具备可用的 **看板** 与 **知识库**（与对话/Agent 上下文打通）。  
5. 执行层基于 **官方 DSH**，产品业务层自建，不 fork 厚重第三方 DSH 桌面发行版当主产品。

### 4.2 非目标（明确不做或长期不做）

- 不复刻 Buzz 的协议层当核心依赖。  
- 阶段 A/B 不做完整多人实时云协作（可先本机多「成员」逻辑 + 单机）。  
- 不把官方 `dsh web` 当作长期唯一主界面（阶段 A 可临时作为主界面验收 Runtime）。  
- 不追求第一期就实现 Monogram 级生成式 UI 的全量；**优先在 1:1 落地轻量 GenUI**。  
- 不运营「又一个 DSH 插件市场品牌」与 anywhere-labs 等发行版正面撞车。

---

## 5. 用户与场景

### 5.1 角色

| 角色 | 描述 | 核心诉求 |
|------|------|----------|
| 个人知识工作者 | 写方案、查资料、推进任务 | 1:1 顺手 + 偶尔拉 Agent 进频道 |
| 小团队负责人 | 分配任务、跟进度 | 看板 + Agent 可被指派 |
| 进阶用户/开发者 | 要本机工具、要可控 | DSH、日志、调试入口官方 Web |

### 5.2 关键场景

1. 早上打开 Flock，1:1 让 Agent 总结知识库里某项目文档。  
2. 在「项目-官网改版」频道里，人和「写作 Agent」「研发 Agent」一起讨论，并生成看板任务。  
3. 将任务指派给 Agent，侧栏看到 Session/Run 状态，失败可 Retry。  
4. 仅需快速问答时，不进频道，只用 1:1。

---

## 6. 核心概念模型

| 概念 | 定义 |
|------|------|
| **Human** | 真人用户 |
| **Agent** | 一级公民成员：有显示名、角色说明、可用 Skills/工具策略、可选「邮箱/私信」能力（产品层身份，执行走 DSH） |
| **DM / 1:1** | 用户与单一 Agent（或通用助手）的对话空间，类 ChatGPT |
| **Channel（频道）** | 多人多 Agent 共享上下文的协作空间 |
| **Session / Run** | 一次 DSH 执行单元；可归属于 DM 或 Channel 中的某条任务 |
| **Board（看板）** | 任务列（如 backlog / doing / review / done），负责人可为 Human 或 Agent |
| **Knowledge** | 文档/片段库，检索结果可注入 Agent 上下文（权限可控） |
| **Runtime** | 本机 DSH 进程 + 端口；由桌面壳托管 |

**原则：** 人与 Agent 在成员列表、指派、@、权限模型上对称；能力差异用「工具策略 / 自动化」表达，而不是「账号低人一等」。

---

## 7. 产品能力总览（分阶段）

### 阶段 A — 本机 Runtime 桌面壳（**当前开发入口**）

**目标：** 干净机器安装后，双击可用官方 DSH Web；壳负责生命周期。

| ID | 需求 | 优先级 |
|----|------|--------|
| A-1 | Tauri 2 桌面应用，macOS / Windows（Linux 可后置） | P0 |
| A-2 | 捆绑 Node + 钉版 `@deepseek-ai/dsh`，用户无需装 Node | P0 |
| A-3 | 自动选 `127.0.0.1` 空闲端口，启动 `dsh web` | P0 |
| A-4 | 探活成功后 WebView 加载官方 UI | P0 |
| A-5 | 单实例；关窗进托盘；托盘退出杀进程树 | P0 |
| A-6 | 崩溃自动重启 + 连续失败熔断（Degraded + 重试） | P0 |
| A-7 | 启动中/失败 Splash；日志目录可打开 | P0 |
| A-8 | 首启 API Key 引导（写入本机，不上传） | P0 |
| A-9 | 开发模式可用 `DSH_BIN` / PATH 上的 dsh | P0 |
| A-10 | 写入 `runtime.json`（port 等）供阶段 B | P1 |
| A-11 | 菜单：Reload、DevTools、检查日志 | P1 |
| A-12 | 应用内自动更新 | P2（A 可只靠 Release 安装包） |

**阶段 A 验收：** 见 §12.1。

### 阶段 B — Flock 最小产品闭环

| ID | 需求 | 优先级 |
|----|------|--------|
| B-1 | 默认 WebView 进入 **Flock UI**（非官方 Web） | P0 |
| B-2 | Forge/Flock Server：本机 API + SQLite | P0 |
| B-3 | 1:1 对话；消息发送触发 DSH Run | P0 |
| B-4 | 创建 Agent（名称、设定、模型策略） | P0 |
| B-5 | 创建频道；添加 Human（本地先仅自己）与 Agent | P0 |
| B-6 | 频道时间线：人消息 + Agent 回复 + 系统状态 | P0 |
| B-7 | 菜单保留「打开官方 DSH Web」调试 | P1 |
| B-8 | 1:1 内轻量 GenUI（按钮确认、简单卡片） | P1 |

### 阶段 C — 协作增强

| ID | 需求 | 优先级 |
|----|------|--------|
| C-1 | 看板完整 CRUD；指派 Human/Agent | P0 |
| C-2 | 知识库上传/索引/检索注入 | P0 |
| C-3 | 按成员聚合 Sessions（参考 OpenClaw 侧栏信息架构） | P1 |
| C-4 | Agent 私信、产品层「邮箱」身份 | P2 |
| C-5 | 多真人协作 / 远程访问 | P2 |

---

## 8. 技术架构（研发约束）

### 8.1 总览

```text
Flock.app (Tauri 2)
├── Supervisor（Rust）
│   ├── DSH Sidecar  → 127.0.0.1:dsh_port
│   └── Flock Server → 127.0.0.1:flock_port   （阶段 B+）
└── WebView
    ├── 阶段 A：官方 dsh web
    └── 阶段 B+：Flock Web UI
```

### 8.2 分层职责

| 层 | 职责 | 禁止 |
|----|------|------|
| Tauri 壳 | 窗口、托盘、单实例、启停、Key 存储入口、更新 | Agent 业务逻辑 |
| Flock Server | 频道、成员、看板、知识元数据、Run 编排 | 重写 DSH 插件运行时 |
| DSH | 模型、工具、Skills、Session | 产品账号体系 |
| Flock Web | 全部产品交互 | 直接 spawn 系统进程 |

### 8.3 技术选型（建议）

| 组件 | 选型 |
|------|------|
| 桌面壳 | **Tauri 2 + Rust** |
| 阶段 A 前端 | 静态 Splash（可无构建器） |
| 阶段 B UI | TypeScript + 现代前端框架（React/Vue 二选一，团队定） |
| 阶段 B API | Node/TypeScript（与 DSH 生态一致）或团队更熟的栈 |
| 本地 DB | SQLite |
| Agent 执行 | 官方 `@deepseek-ai/dsh`（版本钉死） |

### 8.4 工程原则

1. **薄壳：** 参考 xingj404 的进程模型，不 fork anywhere-labs/Minke 等厚发行版作主仓。  
2. **不改 DSH 上游源码** 为默认策略；扩展走配置/插件/侧车 API。  
3. **本机 loopback only**；阶段 A/B 不默认暴露局域网。  
4. **品牌全量使用 Flock**，不出现第三方桌面品牌残留。

---

## 9. 阶段 A 详细设计（开发直接执行）

### 9.1 Supervisor 状态机

```text
Idle → StartingDsh → Ready ⇄（崩溃）StartingDsh
                ↘ Degraded（熔断，用户点重试）
任意态 + 用户退出 → Stopped（杀进程树）
```

- 探活：HTTP `127.0.0.1:port` 200 和/或解析就绪日志行。  
- 连续失败阈值建议：**5 次** 进入 Degraded。  
- 退避：指数退避，上限建议 30s。

### 9.2 启动命令（逻辑）

优先级：

1. 环境变量 `DSH_BIN`（开发）  
2. 安装包内 `resources/runtime`（node + dsh 闭包）  
3. PATH 上的 `dsh`（可选兜底，生产可关闭）

启动参数概念：

```text
web --host 127.0.0.1 --port <port>
```

环境：`DSH_HOME` 指向用户数据目录下隔离路径（如 `.../Flock/dsh-home`），避免污染用户全局配置（策略可配置）。

### 9.3 用户数据目录

| 平台 | 路径（示例） |
|------|----------------|
| macOS | `~/Library/Application Support/Flock/` |
| Windows | `%APPDATA%\Flock\` |

内容建议：

```text
credentials   # 或 OS keychain 引用
dsh-home/
logs/
runtime.json  # { "dsh_port", "dsh_base", "started_at", "dsh_version" }
```

### 9.4 IPC（阶段 A）

| Command | 说明 |
|---------|------|
| `runtime_status` | state / port / last_error / pid |
| `retry_start` | Degraded → 重试 |
| `set_api_key` | 保存 Key 并可选重启 |
| `open_log_dir` | 打开日志 |
| `quit_app` | 完整退出 |

### 9.5 仓库目录（阶段 A 目标结构）

```text
flock-desktop/
├── src-tauri/
│   ├── src/
│   │   ├── main.rs
│   │   ├── lib.rs
│   │   ├── state.rs
│   │   ├── supervisor.rs
│   │   ├── dsh_sidecar.rs
│   │   ├── ports.rs
│   │   ├── paths.rs
│   │   ├── credentials.rs
│   │   └── commands.rs
│   ├── tauri.conf.json
│   └── icons/                 # Flock 品牌
├── resources/runtime/         # 构建产物，可不进 git
│   ├── node/
│   └── dsh/
├── ui-splash/
│   └── index.html
├── scripts/
│   ├── bundle-runtime.sh
│   ├── pin-dsh-version.txt
│   └── smoke.sh
└── README.md
```

### 9.6 阶段 A 任务拆分（可排期）

| 序号 | 任务 | 产出 |
|------|------|------|
| A.0 | Tauri 脚手架、托盘、单实例、关窗隐藏 | 空壳可跑 |
| A.1 | paths / ports | 资源与数据路径稳定 |
| A.2 | dsh_sidecar spawn/探活/kill | 能拉起本机 dsh |
| A.3 | supervisor 状态机 + splash | Ready 导航官方 Web |
| A.4 | bundle-runtime + 钉版本 | 安装包自带 runtime |
| A.5 | 首启 Key | 无 Key 不瞎启或引导后启 |
| A.6 | 熔断、日志、runtime.json | 可诊断、可接 B |
| A.7 | CI 打 macOS/Win 包 + 干净机冒烟 | 验收 A |

---

## 10. 对照 xingj404-lab/dsh-desktop：该抄 / 不该抄清单

**参考仓库：** [https://github.com/xingj404-lab/dsh-desktop](https://github.com/xingj404-lab/dsh-desktop)  

**使用方式：** 行为与结构对齐；**优先读懂后重写**，避免无脑整文件拷贝。遵守其 LICENSE 与版权声明。  
**产品名、bundle id、图标、文案必须全部改为 Flock。**

### 10.1 总则

| 做 | 不做 |
|----|------|
| 抄进程监督、端口、捆绑 runtime、托盘关窗、splash 探活跳转 | 保留 DeepSeek Harness Desktop 品牌与官网 |
| 阶段 A 主界面可用官方 dsh web | 把「永远官方 Web」写成 Flock 长期形态 |
| 自建 Release | 照搬其 OSS 域名、bucket、密钥配置 |

### 10.2 根目录

| 路径 | 决策 | 开发说明 |
|------|------|----------|
| `README.md` / `README.zh-CN.md` | **改写用** | 保留：零环境、Gatekeeper、`DSH_BIN` 开发方式、后端启动说明结构；全文 Flock 化 |
| `CHANGELOG.md` | **不抄** | Flock 自建 |
| `package.json` | **改写用** | 改 name/scripts；仅保留必要 Tauri CLI 依赖 |
| `package-lock.json` | **不抄** | 重新生成 |
| `dsh-version` | **抄思路** | 落地为 `scripts/pin-dsh-version.txt` |
| `.gitignore` | **改写用** | 忽略 `resources/runtime/`、密钥、本地数据 |
| `assets/` 图标源 | **不抄资源** | Flock 视觉；可学生成流程 |

### 10.3 `src/` Splash

| 项 | 决策 | 开发说明 |
|----|------|----------|
| 静态 splash、无重型前端 | **抄思路** | `ui-splash/index.html` |
| Starting / Error+Retry / 跳转 url | **抄行为** | 与 Rust 事件联动 |
| DeepSeek 文案与品牌色 | **不抄** | Flock 文案：「正在启动运行时…」 |

### 10.4 `src-tauri` 配置

| 路径 | 决策 | 开发说明 |
|------|------|----------|
| `Cargo.toml` | **改写用** | `name`/`identifier` → Flock 体系 |
| `Cargo.lock` | **不抄** | 本地生成 |
| `build.rs` | **可参考** | 标准 tauri_build |
| `tauri.conf.json` | **改写用** | **必改** productName、identifier、窗口标题；**必配** runtime 资源进包 |
| `capabilities/` | **改写用** | 最小权限；允许加载本机 `http://127.0.0.1` |
| `icons/` | **不抄** | 全套 Flock 图标 |

### 10.5 Rust 源码（重点）

| 路径 | 决策 | 开发说明 |
|------|------|----------|
| `main.rs` | **可参考** | 保持薄入口 |
| `backend.rs` | **重点对齐行为，建议重写为 `dsh_sidecar.rs`** | 见下表 |
| `lib.rs` | **拆分改写** | 托盘/菜单/窗口/commands 分模块，避免单文件巨石 |

#### `backend.rs` → 必须实现的行为

| 行为 | 要求 |
|------|------|
| 命令解析顺序 | `DSH_BIN` → 捆绑 runtime →（可选）PATH |
| 绑定 | 仅 `127.0.0.1` + 动态端口 |
| 启动 | 等价 `dsh web --host 127.0.0.1 --port <p>` |
| 探活 | 端口可连 / HTTP 就绪后再通知 UI |
| 日志 | stdout/stderr 落盘到 Flock logs |
| 崩溃恢复 | 自动重启 + backoff |
| 退出 | 杀掉子进程（Windows 注意进程树） |
| 事件 | 向 UI 发出 ready / error / stopped 类状态 |

#### `backend.rs` 不要锁死的假设

| 项 | 说明 |
|----|------|
| 永远只有一个 web 后端 | 阶段 B 将增加 Flock Server |
| 第三方品牌字符串 | 全部 Flock |
| 与其 OSS 更新强绑定 | 阶段 A 可不做应用内更新 |

#### `lib.rs` 应对齐的行为

| 行为 | 要求 |
|------|------|
| 单实例 | 第二次启动聚焦已有窗口 |
| 关窗 | 隐藏到托盘，不杀 Runtime |
| 托盘 | 显示主窗口 / 退出 |
| 菜单 | 缩放、Reload、DevTools（P1） |
| 窗口状态记忆 | P1 |

#### Flock 相对增强（xingj404 可能无）

| 项 | 要求 |
|----|------|
| 首启 API Key | P0 |
| 熔断 Degraded | P0 |
| `runtime.json` | P1，阶段 B 依赖 |

### 10.6 `scripts/`

| 项 | 决策 | 开发说明 |
|----|------|----------|
| `bundle-backend.sh` 类 | **重点抄思路** | 实现 `scripts/bundle-runtime.sh` → `resources/runtime` |
| 开发用 PATH/`DSH_BIN` | **抄** | `tauri dev` 不强制每次 bundle |
| Windows 手动 stage 说明 | **写入 Flock README** | 避免 CI/本地踩坑 |
| `setup-rust.sh` / `env.sh` | **可选** | 按团队环境 |
| 图标生成脚本 | **可选** | |
| 日更 npm 自动升 dsh 打 tag | **阶段 A 不做** | 先钉版本可复现 |

### 10.7 `.github/workflows/`

| 项 | 决策 | 开发说明 |
|----|------|----------|
| 多平台 build + GitHub Release | **改写用** | 自有 secrets；产物名 Flock |
| 上传阿里云 OSS 更新 | **不抄其配置** | 自有更新方案后置 |
| `check-dsh-updates.yml` 日更跟上游 | **阶段 A 不进主路径** | 防不可复现 |

### 10.8 对照速查表

```text
xingj404                        Flock 阶段 A
────────────────────────────────────────────
backend.rs                   →  dsh_sidecar.rs（行为对齐，建议重写）
lib.rs                       →  分模块；托盘/单实例/关窗对齐
src/ splash                  →  ui-splash（换皮）
bundle-backend.sh            →  scripts/bundle-runtime.sh
dsh-version                  →  scripts/pin-dsh-version.txt
resources/backend            →  resources/runtime/{node,dsh}
tauri productName/id/icons   →  全部 Flock
OSS/日更 dsh workflow        →  A 阶段省略或后置
品牌与 CHANGELOG             →  不继承
```

### 10.9 建议阅读与实现顺序（研发）

1. README 中 backend 启动说明 + `backend.rs` 行为  
2. `bundle-backend` 思路 → 干净机可跑的 runtime  
3. 托盘 / 单实例 / 关窗  
4. Splash + ready 跳转官方 Web  
5. Key、熔断、`runtime.json`、安装包冒烟  

---

## 11. 阶段 B/C 产品需求摘要（防阶段 A 设计跑偏）

### 11.1 信息架构（目标态）

```text
侧栏：
  - 1:1 / Agent 列表
  - 频道列表
  - 项目/看板入口
  - 知识库
  - 在线成员（人 + Agent）
主区：
  - 对话时间线（1:1 或频道）
  - 可叠加：看板视图、知识检索结果
  - 轻量 GenUI 卡片（先 1:1）
调试：
  - 打开官方 DSH Web（同一 sidecar）
```

### 11.2 Agent 一级公民（产品规则）

- 可创建、编辑、停用（不停用则仍出现在可选指派列表策略由产品定）。  
- 可加入频道、可被 @、可成为看板 assignee。  
- 执行一律经 DSH Run；失败在时间线出系统状态 + Retry。  
- 「邮箱/私信」为产品身份与路由，阶段 C 再做满。

### 11.3 与 DSH 映射

| Flock | DSH |
|-------|-----|
| Agent 设定 | Profile / 系统提示 / Skills 集合 |
| 一次回复或一次任务 | Session / Run |
| 知识检索 | 工具调用 → Flock Knowledge API |
| 看板回写 | 工具调用 → Flock Board API |

---

## 12. 验收标准

### 12.1 阶段 A（发布安装包前必过）

| 编号 | 用例 | 期望 |
|------|------|------|
| QA-A1 | 无 Node 干净机安装 | 能启动到官方 DSH Web |
| QA-A2 | 首启无 Key | 引导或可配置后继续 |
| QA-A3 | 有效 Key 最短对话 | 成功一轮 |
| QA-A4 | 杀 dsh 子进程 | 自动恢复或 Degraded 可重试 |
| QA-A5 | 双开应用 | 仅一实例 |
| QA-A6 | 托盘退出 | 无残留 node/dsh |
| QA-A7 | 仅 loopback | 不监听 `0.0.0.0` |
| QA-A8 | 日志 | 失败时可打开日志定位 |

### 12.2 阶段 B（摘要）

- 默认进入 Flock UI；1:1 能跑通 DSH；能建 Agent 与频道并完成一次频道内 Agent 回复。

---

## 13. 安全与隐私

1. API Key 仅存本机（优先系统钥匙串/凭据管理器；阶段 A 文件存储需权限收敛）。  
2. DSH 与 Flock Server 默认绑定 `127.0.0.1`。  
3. 不采集对话内容到 Flock 自有服务器（阶段 A/B 无云后端）；若未来有云，需单独隐私设计。  
4. 知识库与工作区路径访问需用户授权（阶段 C 细化）。  
5. 打包签名：macOS 公证 / Windows 签名作为发布质量目标（阶段 A 可先内测包 + 文档说明 Gatekeeper）。

---

## 14. 里程碑建议

| 里程碑 | 内容 | 成功标准 |
|--------|------|----------|
| **M1 / 阶段 A** | Flock Desktop Runtime | §12.1 全过 |
| **M2 / 阶段 B** | Flock UI + Server + 1:1 + 频道最小集 | 闭环演示 |
| **M3 / 阶段 C** | 看板 + 知识库 + 侧栏 Sessions | 可日用 |

---

## 15. 开放问题（需产品拍板，不阻塞 A）

1. Flock 商标/域名/应用商店名是否最终确认（现为试用名）。  
2. Agent 默认模型与供应商策略（仅 DeepSeek 或多供应商）。  
3. `DSH_HOME` 是否强制与系统全局 dsh 隔离。  
4. 阶段 B 前端技术栈（React vs Vue）。  
5. 是否支持「连接本机已安装的其他 DSH Desktop」共用 Runtime（后置推荐）。

---

## 16. 附录：名词对照

| 文档中旧称 | 现用 |
|------------|------|
| Forge | **Flock**（产品名） |
| forge-server | **flock-server**（阶段 B） |
| forge-worker profile | **flock-worker**（内部 DSH profile 名建议） |

---

## 17. 交付研发的「第一周」执行清单

1. 新建 `flock-desktop` 仓库（不要以 anywhere-labs/Minke 为 main fork）。  
2. 按 §10 阅读 xingj404，完成 `dsh_sidecar` + splash + 托盘单实例。  
3. 实现 `bundle-runtime` + 钉版本，打出内部安装包。  
4. 干净机跑通 §12.1。  
5. 合并 `runtime.json` 约定，召开阶段 B 接口预审（半小时即可）。

---

**文档结束。**