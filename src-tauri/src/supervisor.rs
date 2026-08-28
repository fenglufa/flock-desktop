//! The supervisor drives the DSH sidecar through its lifecycle: start, probe,
//! auto-restart with exponential backoff, circuit-break into Degraded after
//! repeated failures, and clean stop on quit. Mirrors PRD attachment §8.
//!
//! It uses the same single-worker-loop shape as the reference `start_watchdog`:
//! one thread owns spawn/probe/kill. Stop is signalled with an atomic flag;
//! the current PID is published into managed state so the stop path can send a
//! kill if the loop is blocked in `wait_until_ready`.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager};

use crate::credentials;
use crate::dsh_sidecar::{self, SpawnedDsh};
use crate::paths::{self, AppPaths};
use crate::ports;
use crate::state::AppState;

// Tunables (PRD attachment A-ENG §8.2).
const MAX_CONSECUTIVE_FAIL: u32 = 5;
const BACKOFF_BASE_SECS: f64 = 1.0;
const BACKOFF_MAX: Duration = Duration::from_secs(30);

/// Runtime phase. Mirrors PRD attachment §3.1.
#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuntimePhase {
    Idle,
    Starting,
    Ready,
    Degraded,
    Stopping,
}

/// Status payload sent to the UI and exposed via `runtime_status`.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub phase: RuntimePhase,
    pub dsh_port: Option<u16>,
    pub dsh_base_url: Option<String>,
    pub pid: Option<u32>,
    pub last_error: Option<String>,
    pub restart_count: u32,
    pub dsh_version: Option<String>,
    /// True only when the key wizard is actually required (no key anywhere).
    /// Lets the splash avoid flashing the wizard on a transient Idle when a key
    /// is already configured (e.g. via dsh web).
    pub needs_key_setup: bool,
}

impl Default for RuntimeStatus {
    fn default() -> Self {
        Self {
            phase: RuntimePhase::Idle,
            dsh_port: None,
            dsh_base_url: None,
            pid: None,
            last_error: None,
            restart_count: 0,
            dsh_version: None,
            needs_key_setup: false,
        }
    }
}

/// Stable event names (PRD attachment §3.2).
const EV_STATUS: &str = "runtime://status";
const EV_READY: &str = "runtime://ready";
const EV_ERROR: &str = "runtime://error";

/// The supervisor lives in managed state. Only one watchdog loop runs at a
/// time. `pid` is shared with the stop path so a kill can be issued even while
/// the worker is blocked probing.
pub struct Supervisor {
    app: AppHandle,
    paths: AppPaths,
    status: Mutex<RuntimeStatus>,
    worker_running: Arc<AtomicBool>,
    stopping: Arc<AtomicBool>,
    pub pid: Arc<AtomicU32>,
}

impl Supervisor {
    pub fn new(app: AppHandle, paths: AppPaths) -> Self {
        // Seed the pinned dsh version for status/logs.
        let status = RuntimeStatus {
            dsh_version: read_pinned_version(&paths),
            needs_key_setup: !crate::credentials::is_configured(&paths),
            ..RuntimeStatus::default()
        };
        Self {
            app,
            paths,
            status: Mutex::new(status),
            worker_running: Arc::new(AtomicBool::new(false)),
            stopping: Arc::new(AtomicBool::new(false)),
            pid: Arc::new(AtomicU32::new(0)),
        }
    }

    pub fn status(&self) -> RuntimeStatus {
        self.status.lock().unwrap().clone()
    }

    /// Record the ready address into the live status AND broadcast it, so the
    /// UI gets `dshBaseUrl`/`dshPort` from the status channel too (not only the
    /// one-shot `runtime://ready` event, which can be missed).
    fn set_ready(&self, spawned: &SpawnedDsh) {
        {
            let mut st = self.status.lock().unwrap();
            st.phase = RuntimePhase::Ready;
            st.dsh_port = Some(spawned.port);
            st.dsh_base_url = Some(spawned.base_url.clone());
            st.pid = Some(spawned.pid);
        }
        let current = self.status.lock().unwrap().clone();
        let _ = self.app.emit(EV_STATUS, &current);
    }

    /// Kick off the watchdog if nothing is running yet. If there is no API
    /// key, we stay Idle and let the UI show the key wizard.
    pub fn start(&self) {
        {
            let status = self.status.lock().unwrap();
            if matches!(
                status.phase,
                RuntimePhase::Starting | RuntimePhase::Ready | RuntimePhase::Stopping
            ) {
                return;
            }
        }
        if !credentials::is_configured(&self.paths) {
            self.status.lock().unwrap().phase = RuntimePhase::Idle;
            self.emit_status();
            return;
        }
        self.start_worker();
    }

    /// Start the runtime even without an API key ("稍后设置"). dsh web will
    /// present its own key onboarding, letting the user configure later. Only
    /// spawns if nothing is already running.
    pub fn start_without_key(&self) {
        {
            let status = self.status.lock().unwrap();
            if matches!(
                status.phase,
                RuntimePhase::Starting | RuntimePhase::Ready | RuntimePhase::Stopping
            ) {
                return;
            }
        }
        self.start_worker();
    }

    /// Retry from Degraded or after setting the key. Clears the failure counter
    /// so a fixed config can recover immediately.
    pub fn retry(&self) {
        if self.status.lock().unwrap().phase == RuntimePhase::Stopping {
            return;
        }
        {
            let mut s = self.status.lock().unwrap();
            s.restart_count = 0;
            s.last_error = None;
        }
        self.start_worker();
    }

    /// Stop the runtime and release the process tree (called from quit).
    pub fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        self.set_phase(RuntimePhase::Stopping);
        self.emit_status();
        // If a child is running (or probing), kill it — this also unblocks the
        // probing `connect` path.
        let pid = self.pid.load(Ordering::SeqCst);
        if pid != 0 {
            dsh_sidecar::kill_pid(pid);
        }
        paths::clear_runtime_json(&self.paths.runtime_json);
        self.pid.store(0, Ordering::SeqCst);
        self.set_phase(RuntimePhase::Idle);
        self.emit_status();
    }

    fn start_worker(&self) {
        // dsh credentials-local 要求 .credentials.yaml owner-only；历史遗留的 0644
        // 会在启动时把 dsh 拒绝而出错，先兜底修正。
        credentials::ensure_dsh_credentials_owner_only(&self.paths.credentials_yaml);
        if self.worker_running.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = self.app.clone();
        let paths = clone_paths(&self.paths);
        let stopping = self.stopping.clone();
        let pid = self.pid.clone();
        let running = self.worker_running.clone();

        std::thread::spawn(move || {
            watchdog(app, paths, stopping, pid);
            // Release the one-worker lock so a later retry() can restart.
            running.store(false, Ordering::SeqCst);
        });
    }

    fn set_phase(&self, phase: RuntimePhase) {
        self.status.lock().unwrap().phase = phase;
    }

    fn emit_status(&self) {
        let status = self.status();
        let _ = self.app.emit(EV_STATUS, &status);
    }
}

/// Single watchdog loop. Returns when the child is Ready and exits, when we
/// Degrade, or when `stop()` sets the stopping flag.
fn watchdog(app: AppHandle, paths: AppPaths, stopping: Arc<AtomicBool>, shared_pid: Arc<AtomicU32>) {
    let mut restart_count: u32 = 0;

    loop {
        if stopping.load(Ordering::SeqCst) {
            break;
        }
        emit_status(&app, RuntimePhase::Starting, None, restart_count, &paths);

        // Fresh API key each attempt so set_api_key takes effect on retry.
        let mut extra_env = Vec::new();
        if let Some(key) = credentials::load_api_key() {
            extra_env.push(("DEEPSEEK_API_KEY".to_string(), key));
        }

        let port = match ports::allocate_loopback_port() {
            Ok(p) => p,
            Err(e) => {
                emit_error(&app, &e, restart_count, &paths);
                if on_failure(&app, &e, restart_count, &stopping, &paths) {
                    break;
                }
                restart_count += 1;
                continue;
            }
        };

        let cfg = dsh_sidecar::SidecarConfig {
            paths: clone_paths(&paths),
            port,
            extra_env,
        };

        let spawned = match dsh_sidecar::spawn_dsh(cfg) {
            Ok(s) => s,
            Err(e) => {
                emit_error(&app, &e, restart_count, &paths);
                if on_failure(&app, &e, restart_count, &stopping, &paths) {
                    break;
                }
                restart_count += 1;
                continue;
            }
        };

        let mut spawned = spawned;
        shared_pid.store(spawned.pid, Ordering::SeqCst);

        // Probe until ready, child exit, or timeout.
        let outcome = dsh_sidecar::probe_until_ready(
            &mut spawned.child,
            port,
            dsh_sidecar::PROBE_TIMEOUT,
            dsh_sidecar::PROBE_INTERVAL,
        );

        match outcome {
            dsh_sidecar::ProbeOutcome::Ready => {
                mark_ready(&app, &paths, &spawned, restart_count);
                // Block until the child exits (a crash), or we are stopped.
                let exit = wait_for_exit(&mut spawned, &stopping);
                shared_pid.store(0, Ordering::SeqCst);
                if stopping.load(Ordering::SeqCst) {
                    break;
                }
                let msg = format!("dsh 进程意外退出（{exit}），正在尝试恢复…");
                emit_error(&app, &msg, restart_count, &paths);
                if on_failure(&app, &msg, restart_count, &stopping, &paths) {
                    break;
                }
                restart_count += 1;
            }
            dsh_sidecar::ProbeOutcome::Exited(status) => {
                let tail = dsh_sidecar::read_log_tail(&spawned.log_file, 2048);
                dsh_sidecar::kill_dsh(&mut spawned);
                shared_pid.store(0, Ordering::SeqCst);
                let msg = format!("dsh 探活前退出（{status}）：\n{tail}");
                emit_error(&app, &msg, restart_count, &paths);
                if on_failure(&app, &msg, restart_count, &stopping, &paths) {
                    break;
                }
                restart_count += 1;
            }
            dsh_sidecar::ProbeOutcome::TimedOut => {
                let tail = dsh_sidecar::read_log_tail(&spawned.log_file, 2048);
                dsh_sidecar::kill_dsh(&mut spawned);
                shared_pid.store(0, Ordering::SeqCst);
                let msg = format!("启动超时（{}s）：\n{tail}", dsh_sidecar::PROBE_TIMEOUT.as_secs());
                emit_error(&app, &msg, restart_count, &paths);
                if on_failure(&app, &msg, restart_count, &stopping, &paths) {
                    break;
                }
                restart_count += 1;
            }
        }
    }
}

/// Increment the failure counter and apply the circuit breaker. If we exceeded
/// the threshold, emit Degraded and return true (stop). Otherwise sleep the
/// exponential backoff (interruptible by stop) and return whether to keep
/// going.
fn on_failure(app: &AppHandle, msg: &str, restart: u32, stopping: &Arc<AtomicBool>, paths: &AppPaths) -> bool {
    if stopping.load(Ordering::SeqCst) {
        return true;
    }
    paths::clear_runtime_json(&paths.runtime_json);
    let next = restart + 1;
    if next >= MAX_CONSECUTIVE_FAIL {
        emit_degraded(app, msg, paths);
        return true;
    }
    // Sleep the backoff (interruptible) before retrying.
    let secs = (BACKOFF_BASE_SECS * 2f64.powi((next - 1) as i32)).min(BACKOFF_MAX.as_secs_f64());
    let deadline = Instant::now() + Duration::from_millis((secs * 1000.0) as u64);
    while Instant::now() < deadline {
        if stopping.load(Ordering::SeqCst) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    stopping.load(Ordering::SeqCst)
}

/// Block until the child exits. Returns the exit description. If `stopping` we
/// return early (the caller checks the flag).
fn wait_for_exit(spawned: &mut SpawnedDsh, stopping: &Arc<AtomicBool>) -> String {
    loop {
        match spawned.child.try_wait() {
            Ok(Some(st)) => return format!("{st}"),
            Ok(None) => {
                if stopping.load(Ordering::SeqCst) {
                    return "stopped".to_string();
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(e) => return format!("error: {e}"),
        }
    }
}

fn mark_ready(app: &AppHandle, paths: &AppPaths, spawned: &SpawnedDsh, restart: u32) {
    let version = read_pinned_version(paths).unwrap_or_default();
    let info = paths::RuntimeInfo {
        dsh_port: spawned.port,
        dsh_base: spawned.base_url.clone(),
        dsh_version: version.clone(),
        started_at: timestamp(),
        pid: spawned.pid,
    };
    let _ = paths::write_runtime_json(&paths.runtime_json, &info);

    let _ = app.emit(
        EV_READY,
        serde_json::json!({ "url": spawned.base_url, "port": spawned.port }),
    );

    // Update the live status with the real address and re-emit it, so the UI is
    // guaranteed a `dshBaseUrl`/`dshPort` even if the one-shot ready event is
    // missed (fixes the front-end falling back to a wrong 127.0.0.1:3080).
    if let Some(state) = app.try_state::<AppState>() {
        if let Some(sup) = state.supervisor.lock().unwrap().as_ref() {
            sup.set_ready(spawned);
            return;
        }
    }
    // Fallback (no supervisor in state yet): broadcast as before.
    emit_status(
        app,
        RuntimePhase::Ready,
        None,
        restart,
        paths,
    );
}

fn emit_status(app: &AppHandle, phase: RuntimePhase, last_error: Option<String>, restart: u32, paths: &AppPaths) {
    let status = RuntimeStatus {
        phase,
        dsh_port: None,
        dsh_base_url: None,
        pid: None,
        last_error,
        restart_count: restart,
        dsh_version: read_pinned_version(paths),
        needs_key_setup: !crate::credentials::is_configured(paths),
    };
    let _ = app.emit(EV_STATUS, &status);
}

fn emit_error(app: &AppHandle, msg: &str, restart: u32, paths: &AppPaths) {
    let _ = app.emit(EV_ERROR, serde_json::json!({ "message": msg, "phase": "Starting" }));
    let status = RuntimeStatus {
        phase: RuntimePhase::Starting,
        dsh_port: None,
        dsh_base_url: None,
        pid: None,
        last_error: Some(msg.to_string()),
        restart_count: restart,
        dsh_version: read_pinned_version(paths),
        needs_key_setup: !crate::credentials::is_configured(paths),
    };
    let _ = app.emit(EV_STATUS, &status);
}

fn emit_degraded(app: &AppHandle, msg: &str, paths: &AppPaths) {
    let _ = app.emit(EV_ERROR, serde_json::json!({ "message": msg, "phase": "Degraded" }));
    let status = RuntimeStatus {
        phase: RuntimePhase::Degraded,
        dsh_port: None,
        dsh_base_url: None,
        pid: None,
        last_error: Some(msg.to_string()),
        restart_count: MAX_CONSECUTIVE_FAIL,
        dsh_version: read_pinned_version(paths),
        needs_key_setup: !crate::credentials::is_configured(paths),
    };
    let _ = app.emit(EV_STATUS, &status);
}

fn read_pinned_version(paths: &AppPaths) -> Option<String> {
    std::fs::read_to_string(&paths.pin_version_file)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn timestamp() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}", now.as_secs())
}

fn clone_paths(p: &AppPaths) -> AppPaths {
    AppPaths {
        resource_runtime_dir: p.resource_runtime_dir.clone(),
        bundled_node: p.bundled_node.clone(),
        bundled_dsh_root: p.bundled_dsh_root.clone(),
        flock_profile_template: p.flock_profile_template.clone(),
        pin_version_file: p.pin_version_file.clone(),
        app_data_dir: p.app_data_dir.clone(),
        dsh_home: p.dsh_home.clone(),
        credentials_yaml: p.credentials_yaml.clone(),
        logs_dir: p.logs_dir.clone(),
        runtime_json: p.runtime_json.clone(),
        workspace_dir: p.workspace_dir.clone(),
    }
}
