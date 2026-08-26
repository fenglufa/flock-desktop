# 工程附件：阶段 A 接口与伪代码（Supervisor / DSH Sidecar）

**归属文档：** Flock PRD v1.0  
**附件版本：** A-ENG-1.0  
**范围：** 仅阶段 A（Tauri 壳 + 本机 DSH + Splash → 官方 `dsh web`）  
**语言说明：** 下列为 **Rust 风格伪代码 / 接口契约**，非可直接粘贴的完整实现；类型名可按团队习惯调整。

---

## 1. 目标与边界

### 1.1 本附件保证的能力

| 能力 | 说明 |
|------|------|
| 解析并启动 DSH | 优先包内 runtime，开发可用 `DSH_BIN` |
| 仅监听 loopback | `127.0.0.1` + 动态端口 |
| 探活与状态广播 | Splash / 前端可知 Starting / Ready / Degraded |
| 崩溃恢复与熔断 | 自动重启 + 达上限进入 Degraded |
| 干净退出 | 托盘「退出」杀掉子进程树 |
| 给阶段 B 留钩子 | 持久化 `runtime.json` |

### 1.2 本附件不做

- Flock Server / 频道 / 看板  
- 修改 DSH 上游  
- 应用内自动更新（可另附件）  
- 多 DSH 实例并行（阶段 A 单实例 sidecar）

---

## 2. 模块划分

```text
src-tauri/src/
├── state.rs           # 共享状态、枚举
├── paths.rs           # 资源路径、用户数据目录
├── ports.rs           # 选空闲端口
├── credentials.rs     # API Key 读写
├── dsh_sidecar.rs     # 进程：resolve / spawn / probe / kill / 读日志
├── supervisor.rs      # 状态机：何时 start/restart/degrade/stop
├── commands.rs        # Tauri invoke API
└── lib.rs             # 组装托盘、窗口、启动 supervisor
```

**依赖方向（允许）：**

```text
lib/commands → supervisor → dsh_sidecar → paths/ports
supervisor → state, credentials
dsh_sidecar 不依赖 UI
```

---

## 3. 共享状态与事件契约

### 3.1 运行时状态枚举

```rust
enum RuntimePhase {
    Idle,         // 尚未启动，或已 Stopped 后的静止
    Starting,     // 正在 spawn + 探活
    Ready,        // 官方 Web 可访问
    Degraded,     // 熔断，需用户 Retry
    Stopping,     // 正在杀进程
}

struct RuntimeStatus {
    phase: RuntimePhase,
    dsh_port: Option<u16>,
    dsh_base_url: Option<String>,  // "http://127.0.0.1:{port}"
    pid: Option<u32>,
    last_error: Option<String>,
    restart_count: u32,            // 自上次成功 Ready 以来的连续失败次数
    dsh_version: Option<String>,   // 来自 pin 或探测
}
```

### 3.2 进程内事件（Supervisor → UI）

通过 Tauri `emit` 推到 Splash（事件名建议稳定，阶段 B 可复用）：

| 事件名 | Payload | 时机 |
|--------|---------|------|
| `runtime://status` | `RuntimeStatus` | 任意 phase 变化 |
| `runtime://ready` | `{ url: string, port: u16 }` | 进入 Ready（便于 Splash 直接跳转） |
| `runtime://error` | `{ message: string, phase: "Degraded"\|"Starting" }` | 失败或熔断 |

Splash 也可轮询 `invoke('runtime_status')`；**以事件为主、轮询为辅**。

### 3.3 `runtime.json`（阶段 B 钩子）

路径：`{app_data_dir}/runtime.json`

```json
{
  "dsh_port": 52341,
  "dsh_base": "http://127.0.0.1:52341",
  "dsh_version": "0.1.1-rc.x",
  "started_at": "2026-08-26T03:00:00Z",
  "pid": 12345
}
```

- **写入：** 每次进入 `Ready` 时覆盖写。  
- **清除：** 进入 `Stopped` / 应用退出时删除或写 `phase: stopped`（二选一，团队统一即可；建议删除 port 避免 B 连死端口）。

---

## 4. `paths` 接口

```rust
struct AppPaths {
    // 安装包内（只读）
    resource_runtime_dir: PathBuf,  // .../resources/runtime
    bundled_node: PathBuf,          // runtime/node 或 node.exe
    bundled_dsh_root: PathBuf,      // runtime/dsh（含 node_modules/@deepseek-ai/dsh）
    pin_version_file: PathBuf,      // 可选：包内 pin

    // 用户数据（可写）
    app_data_dir: PathBuf,          // .../Flock/
    dsh_home: PathBuf,              // .../Flock/dsh-home/
    logs_dir: PathBuf,              // .../Flock/logs/
    runtime_json: PathBuf,          // .../Flock/runtime.json
    credentials_path: PathBuf,      // 若文件存 Key
}

fn resolve_paths(app: &AppHandle) -> Result<AppPaths>;
// 确保 logs_dir、dsh_home、app_data_dir 存在（create_dir_all）
```

**Windows / macOS：** 一律用 Tauri `path` API，禁止写死开发机绝对路径。

---

## 5. `ports` 接口

```rust
/// 在 127.0.0.1 上绑定 port 0，取系统分配端口后立刻释放，供子进程使用。
/// 注意：存在极小 TOCTOU 窗口；阶段 A 可接受。若需更严，可改为由 sidecar 传 port 0
/// 再解析就绪日志中的实际端口（若上游支持）。
fn allocate_loopback_port() -> Result<u16>;
```

约束：

- Host **仅** `127.0.0.1`  
- 禁止默认 `0.0.0.0`

---

## 6. `credentials` 接口

```rust
struct Credentials {
    api_key: Option<String>,
}

fn load_credentials(paths: &AppPaths) -> Result<Credentials>;
fn save_api_key(paths: &AppPaths, key: &str) -> Result<()>;
fn has_api_key(paths: &AppPaths) -> bool;
```

阶段 A 最小实现：

- 文件：`app_data_dir` 下受限权限文件，或  
- 系统 Keychain / Windows Credential Manager（推荐进阶）

启动策略（与产品一致）：

```text
if !has_api_key():
    UI 仅显示向导（phase 可保持 Idle）
    不 spawn DSH
else:
    supervisor.start()
```

Key 注入 DSH 的方式 **必须对照当前 `@deepseek-ai/dsh` 文档**（环境变量名以官方为准）。伪代码用占位：

```rust
env.insert("DEEPSEEK_API_KEY", key); // 示例名，实现时改成官方要求
// 或写入 dsh_home 下官方期望的配置文件
```

---

## 7. `dsh_sidecar` 接口与伪代码

### 7.1 对外 API

```rust
struct SidecarConfig {
    paths: AppPaths,
    port: u16,
    extra_env: HashMap<String, String>,
}

struct SpawnedDsh {
    child: Child,           // 平台进程句柄
    pid: u32,
    port: u16,
    base_url: String,
    log_file: PathBuf,
}

enum ResolveError {
    NotFound,
    InvalidBundle,
    Io(String),
}

enum ProbeError {
    Timeout,
    Io(String),
}

/// 解析启动命令：可执行文件 + args + 工作目录
fn resolve_launch_command(paths: &AppPaths) -> Result<LaunchCommand, ResolveError>;

fn spawn_dsh(cfg: SidecarConfig) -> Result<SpawnedDsh, String>;

/// 探活直到成功或超时
fn probe_until_ready(base_url: &str, timeout: Duration, interval: Duration) -> Result<(), ProbeError>;

/// 杀掉进程树（Windows 需额外处理）
fn kill_dsh(spawned: &mut SpawnedDsh) -> Result<()>;

/// 非阻塞检查子进程是否仍在运行
fn is_alive(spawned: &SpawnedDsh) -> bool;
```

### 7.2 命令解析优先级

```text
function resolve_launch_command(paths):
    // 1) 开发强制
    if env_var("DSH_BIN") is Some(bin) and bin exists:
        return LaunchCommand { program: bin, args: ["web", "--host", "127.0.0.1", "--port", "{port}"], ... }
        // port 在 spawn 时再填

    // 2) 包内 runtime
    if paths.bundled_node exists AND paths.bundled_dsh_root exists:
        // 两种常见形态，实现时按实际包结构二选一或都支持：
        // a) node + 运行 dsh 包入口 js
        // b) 包内 .bin/dsh 脚本
        return LaunchCommand from bundle

    // 3) PATH（建议仅 debug build 启用）
    if cfg!(debug) and which("dsh"):
        return LaunchCommand { program: "dsh", args: ["web", ...] }

    return NotFound
```

### 7.3 Spawn 伪代码

```text
function spawn_dsh(cfg):
    cmd = resolve_launch_command(cfg.paths)
    if cmd failed: return error

    create_dir_all(cfg.paths.logs_dir)
    log_path = cfg.paths.logs_dir / "dsh-stderr.log"

    env = current_env()
    env["DSH_HOME"] = cfg.paths.dsh_home
    merge cfg.extra_env   // 含 API Key
    // 可选：减少污染
    // env remove npm 全局干扰项（按需）

    args = ["web", "--host", "127.0.0.1", "--port", cfg.port.to_string()]
    // 若官方 CLI 子命令不同，以 pin 版本官方文档为准

    child = process::Command::new(cmd.program)
        .args(args)
        .envs(env)
        .stdout(Stdio::piped())  // 或继承到日志
        .stderr(Stdio::piped())
        .spawn()

    start background task: tee stdout/stderr → log_path

    return SpawnedDsh { child, pid, port: cfg.port, base_url: "http://127.0.0.1:{port}", log_file: log_path }
```

### 7.4 探活伪代码

```text
function probe_until_ready(base_url, timeout=45s, interval=150ms):
    deadline = now + timeout
    while now < deadline:
        // 方式 A：TCP 连接 port
        // 方式 B：HTTP GET base_url 或 base_url + "/" 期望 2xx/3xx
        if http_ok(base_url):
            return Ok
        sleep(interval)
    return Timeout
```

可选增强：若官方打印 `dsh web: http://127.0.0.1:xxxx`，可解析日志确认端口（当使用 `--port 0` 由子进程自选时更有用）。阶段 A 若由父进程分配端口，HTTP 探活足够。

### 7.5 Kill 伪代码

```text
function kill_dsh(spawned):
    // Unix: kill(-pid_group) 或 kill child + 已知子孙
    // Windows: 创建 Job Object 并在 spawn 时放入 Job，或 taskkill /T
    try graceful (SIGTERM / 关闭）等待 2s
    then force kill
```

---

## 8. `supervisor` 接口与状态机伪代码

### 8.1 对外 API

```rust
struct Supervisor {
    // 内部持有：AppHandle、AppPaths、Option<SpawnedDsh>、RuntimeStatus、
    // restart 计数、熔断阈值、异步任务 handle
}

impl Supervisor {
    fn new(app: AppHandle, paths: AppPaths) -> Self;

    /// 应用启动且已有 Key 时调用
    fn start(&self);

    /// Degraded 下用户点击重试；或设置 Key 后
    fn retry(&self);

    /// 托盘退出
    fn stop(&self);

    fn status(&self) -> RuntimeStatus;
}
```

### 8.2 常量（可配置）

```text
PROBE_TIMEOUT        = 45s
PROBE_INTERVAL       = 150ms
MAX_CONSECUTIVE_FAIL = 5
BACKOFF_BASE         = 1s
BACKOFF_MAX          = 30s
```

### 8.3 状态机伪代码

```text
function start():
    if phase in [Starting, Ready, Stopping]: return
    if !has_api_key():
        set phase Idle
        emit status
        return
    spawn_attempt(reset_counter=false)

function retry():
    if phase == Stopping: return
    restart_count = 0
    last_error = None
    spawn_attempt(reset_counter=true)

function spawn_attempt(...):
    set phase Starting
    emit status
    clear old spawned if any (kill)

    port = allocate_loopback_port()
    cfg = SidecarConfig { paths, port, extra_env: from credentials }

    match spawn_dsh(cfg):
        Err(e):
            on_failure(e)
            return
        Ok(spawned):
            store spawned
            match probe_until_ready(spawned.base_url):
                Err(e):
                    kill_dsh(spawned)
                    on_failure(e)
                Ok:
                    phase = Ready
                    restart_count = 0
                    write runtime.json
                    emit ready { url, port }
                    emit status
                    watch_child(spawned)   // 后台

function watch_child(spawned):
    wait until child exits OR supervisor stop
    if supervisor is Stopping: return
    // 意外退出
    on_failure("dsh exited unexpectedly, code=...")

function on_failure(message):
    last_error = message
    restart_count += 1
    if restart_count >= MAX_CONSECUTIVE_FAIL:
        phase = Degraded
        emit error
        emit status
        return
    phase = Starting
    emit status
    sleep min(BACKOFF_BASE * 2^(restart_count-1), BACKOFF_MAX)
    if phase == Stopping: return
    spawn_attempt()

function stop():
    phase = Stopping
    emit status
    if spawned: kill_dsh(spawned); clear
    delete or invalidate runtime.json
    phase = Idle
    emit status
```

### 8.4 与窗口生命周期

```text
on_window_close_requested:
    prevent exit
    window.hide()
    // 不调用 supervisor.stop()

on_tray_quit:
    supervisor.stop()
    app.exit(0)

on_app_setup:
    paths = resolve_paths()
    supervisor = Supervisor::new(...)
    if has_api_key(): supervisor.start()
    else: show key wizard / splash 等待 set_api_key
```

---

## 9. Tauri Commands（前端契约）

```rust
#[tauri::command]
fn runtime_status(state: State<Supervisor>) -> RuntimeStatus;

#[tauri::command]
fn retry_start(state: State<Supervisor>) -> Result<(), String>;

#[tauri::command]
fn set_api_key(state: State<Supervisor>, key: String) -> Result<(), String>;
// 内部：save_api_key → supervisor.retry() 或 start()

#[tauri::command]
fn open_log_dir(paths: State<AppPaths>) -> Result<(), String>;

#[tauri::command]
fn quit_app(app: AppHandle, state: State<Supervisor>) -> Result<(), String>;
// supervisor.stop(); app.exit(0)
```

### Splash 伪逻辑

```text
onLoad:
    listen("runtime://ready", ({url}) => location.href = url)
    listen("runtime://status", updateUI)
    status = invoke("runtime_status")
    render(status)

onClickRetry:
    invoke("retry_start")

onSubmitKey(key):
    invoke("set_api_key", { key })
```

---

## 10. 线程与并发约束

| 规则 | 说明 |
|------|------|
| Supervisor 状态变更串行化 | 用 `Mutex` / `tokio::sync::Mutex`，避免双重 spawn |
| 探活不阻塞 UI 线程 | 异步任务中执行 |
| 同时只允许一个 `SpawnedDsh` | spawn 前先 kill 旧进程 |
| 单实例应用锁 | 在 `lib` 启动最早处获取；与 supervisor 无关但必须有 |

---

## 11. 错误码 / 用户可见文案（建议）

| 内部原因 | 用户文案（示例） |
|----------|------------------|
| ResolveError::NotFound | 未找到本机运行时，请重装 Flock |
| ProbeError::Timeout | 启动超时，可查看日志后重试 |
| 无 API Key | 请先配置 API Key |
| 熔断 | 多次启动失败，已暂停自动重试 |
| 进程意外退出 | 运行时已退出，正在尝试恢复… |

---

## 12. 测试用例（工程级）

| ID | 步骤 | 期望 |
|----|------|------|
| T1 | mock 不存在的 bundle + 无 DSH_BIN | NotFound → Degraded/错误，不崩壳 |
| T2 | 正确 spawn + 本地 mock HTTP | Ready + runtime.json 有 port |
| T3 | 探活阶段杀进程 | 进入重启或计数增加 |
| T4 | 连续失败 ≥ 5 | Degraded，不再狂刷进程 |
| T5 | retry_start | 计数清零并再次 Starting |
| T6 | stop 后进程列表 | 无残留 node/dsh |
| T7 | 无 Key 调用 start | 不 spawn |
| T8 | 双开 App | 第二实例不启动第二套 DSH |

---

## 13. 实现检查清单（PR 合并前）

- [ ] 仅 `127.0.0.1`  
- [ ] 生产默认只用包内 runtime  
- [ ] `DSH_HOME` 在 Flock 用户数据目录  
- [ ] Ready 写 `runtime.json`，退出清理  
- [ ] 日志可打开  
- [ ] 关窗 ≠ 杀 DSH；退出 = 杀 DSH  
- [ ] 无 Flock/第三方错误品牌字符串  
- [ ] Windows 进程树可杀净  
- [ ] pin 版本号写入 status 或日志头  

---

## 14. 与阶段 B 的衔接点

阶段 B 新增 `flock_server` 时：

```text
Supervisor 扩展 phase：StartingDsh → StartingFlock → Ready
Ready 时 dsh_port + flock_port 均写入 runtime.json
WebView 默认跳转 flock UI；菜单「官方 DSH Web」→ dsh_base
```

本附件的 `dsh_sidecar` **应无需改协议**，仅由 Supervisor 多编排一个子进程。

---

**附件结束。**

研发实现时以 **§7 dsh_sidecar + §8 supervisor + §9 commands** 为最小闭环；官方 CLI 参数与环境变量名以 **当前 pin 的 `@deepseek-ai/dsh` 文档** 为最终校准源，若与上文占位不一致，以官方为准并回写本附件修订记录。