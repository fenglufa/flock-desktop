//! DSH sidecar: resolve the launch command, spawn `dsh web`, probe readiness,
//! and kill the process tree. This module never talks to the UI directly.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::paths::AppPaths;

pub const PROBE_TIMEOUT: Duration = Duration::from_secs(45);
pub const PROBE_INTERVAL: Duration = Duration::from_millis(150);

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
fn hide_console_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(CREATE_NO_WINDOW);
}

/// How the dsh binary is invoked.
#[derive(Debug, Clone)]
pub enum DshCommand {
    /// A directly-executable `dsh` (from DSH_BIN, bundled dsh, or PATH).
    Direct(PathBuf),
    /// Bundled node running the dsh bin script.
    Node { node: PathBuf, script: PathBuf },
}

#[derive(Debug, Clone)]
pub struct LaunchCommand {
    pub program: PathBuf,
    pub args_prefix: Vec<String>,
}

impl LaunchCommand {
    fn from(cmd: &DshCommand) -> Self {
        match cmd {
            DshCommand::Direct(bin) => Self {
                program: bin.clone(),
                args_prefix: vec![],
            },
            DshCommand::Node { node, script } => Self {
                program: node.clone(),
                // dsh's bin.js expects its args after a `--` guard; the web
                // args are appended after Spawn with the port filled in.
                args_prefix: vec![script.to_string_lossy().into_owned()],
            },
        }
    }
}

/// Windows verbatim paths (`\\?\C:\...`) are rejected by Node as argument /
/// cwd values; normalize them while resolving the command line.
#[cfg(windows)]
fn child_process_path(path: PathBuf) -> PathBuf {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    const VERBATIM: &[u16] = &[b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    const UNC: &[u16] = &[b'U' as u16, b'N' as u16, b'C' as u16, b'\\' as u16];
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    let Some(rest) = wide.strip_prefix(VERBATIM) else {
        return path;
    };
    let normalized = if let Some(unc_rest) = rest.strip_prefix(UNC) {
        let mut value = vec![b'\\' as u16, b'\\' as u16];
        value.extend_from_slice(unc_rest);
        value
    } else {
        rest.to_vec()
    };
    PathBuf::from(OsString::from_wide(&normalized))
}

#[cfg(not(windows))]
fn child_process_path(path: PathBuf) -> PathBuf {
    path
}

/// Resolve the launch command in priority order:
/// 1. `DSH_BIN` env override (dev),
/// 2. bundled runtime (`resources/runtime`),
/// 3. `dsh` on PATH (debug builds only).
pub fn resolve_launch_command(paths: &AppPaths) -> Result<DshCommand, String> {
    // 1) dev override
    if let Ok(bin) = std::env::var("DSH_BIN") {
        if !bin.is_empty() {
            return Ok(DshCommand::Direct(PathBuf::from(bin)));
        }
    }

    // 2) bundled runtime
    if paths.bundled_node.exists() {
        let script = paths
            .bundled_dsh_root
            .join("node_modules")
            .join("@deepseek-ai")
            .join("dsh")
            .join("lib")
            .join("bin.js");
        if script.exists() {
            return Ok(DshCommand::Node {
                node: child_process_path(paths.bundled_node.clone()),
                script: child_process_path(script),
            });
        }
    }

    // 3) PATH (debug only by default)
    if cfg!(debug_assertions) {
        if let Ok(out) = Command::new("sh").arg("-c").arg("command -v dsh").output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return Ok(DshCommand::Direct(PathBuf::from(s)));
                }
            }
        }
    }

    Err(
        "未找到本机 DSH 运行时：请先运行 scripts/bundle-runtime.sh 打包运行时，\
         或设置 DSH_BIN 指向你的 dsh 可执行文件。"
            .to_string(),
    )
}

/// A spawned `dsh web` process, plus the log file it tees into.
pub struct SpawnedDsh {
    pub child: Child,
    pub pid: u32,
    pub port: u16,
    pub base_url: String,
    pub log_file: PathBuf,
}

/// Config for spawning the sidecar.
pub struct SidecarConfig {
    pub paths: AppPaths,
    pub port: u16,
    /// Extra environment variables (e.g. the API key). Values are injected as-is.
    pub extra_env: Vec<(String, String)>,
}

/// Spawn `dsh web --host 127.0.0.1 --port <port>` with `DSH_HOME` pointing at
/// the Flock-managed dsh-home directory and stdout/stderr teed to a log file.
pub fn spawn_dsh(cfg: SidecarConfig) -> Result<SpawnedDsh, String> {
    let launch = LaunchCommand::from(&resolve_launch_command(&cfg.paths)?);

    std::fs::create_dir_all(&cfg.paths.logs_dir)
        .map_err(|e| format!("failed to create logs dir: {e}"))?;
    let log_file = cfg
        .paths
        .logs_dir
        .join(format!("dsh-{}.log", std::process::id()));

    let port_s = cfg.port.to_string();
    let base_url = format!("http://127.0.0.1:{}", cfg.port);

    let mut command = Command::new(&launch.program);
    command
        .args(&launch.args_prefix)
        .arg("web")
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(&port_s)
        // The desktop app wraps dsh's Web UI in its own window; tell dsh not to
        // also launch the system browser (official `web` flag, see dsh --help).
        .arg("--no-open");

    // Pin an isolated home so dsh never touches the user's global config.
    command
        .env("DSH_HOME", &cfg.paths.dsh_home)
        .envs(cfg.extra_env)
        // Fixed workspace so dsh groups sessions predictably.
        .current_dir(&cfg.paths.workspace_dir);

    #[cfg(windows)]
    hide_console_window(&mut command);

    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to start dsh: {e}"))?;

    let pid = child.id();

    // Tee stdout/stderr into the log file in a background thread.
    let log = log_file.clone();
    if let Some(stdout) = child.stdout.take() {
        tee(stdout, log.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        tee(stderr, log);
    }

    Ok(SpawnedDsh {
        child,
        pid,
        port: cfg.port,
        base_url,
        log_file,
    })
}

/// Drain a pipe and append to `log` (creating/truncating it). Capped at a
/// bounded tail so a verbose child can't exhaust memory.
fn tee<R: Read + Send + 'static>(reader: R, log: std::path::PathBuf) {
    std::thread::spawn(move || {
        let mut reader = reader;
        let mut buf = [0u8; 4096];
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(log)
            .ok();
        let mut tail = Vec::new();
        const TAIL_CAP: usize = 256 * 1024;
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if let Some(f) = file.as_mut() {
                        let _ = f.write_all(&buf[..n]);
                    }
                    tail.extend_from_slice(&buf[..n]);
                    if tail.len() > TAIL_CAP {
                        tail.drain(..tail.len() - TAIL_CAP);
                    }
                }
            }
        }
    });
}

/// Probe until the backend answers on TCP, with a timeout. Returns the process
/// tail of stderr/stdout on failure for diagnostics.
#[derive(Debug)]
pub enum ProbeOutcome {
    Ready,
    /// The child exited before becoming ready.
    Exited(std::process::ExitStatus),
    TimedOut,
}

/// Poll a TCP connection on 127.0.0.1:<port> every interval, while watching
/// `child`: if the child exits first we detect it immediately instead of
/// waiting out the full timeout.
pub fn probe_until_ready(child: &mut Child, port: u16, timeout: Duration, interval: Duration) -> ProbeOutcome {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if let Ok(Some(status)) = child.try_wait() {
            return ProbeOutcome::Exited(status);
        }
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return ProbeOutcome::Ready;
        }
        std::thread::sleep(interval);
    }
    ProbeOutcome::TimedOut
}

/// Terminate a backend process by pid (no handle). Used by the stop path when
/// the watchdog may be blocked probing. Unix: SIGTERM then SIGKILL. Windows:
/// `taskkill /T /F` kills the whole tree.
pub fn kill_pid(pid: u32) {
    #[cfg(unix)]
    {
        unsafe {
            libc::kill(pid as i32, libc::SIGTERM);
        }
        for _ in 0..30 {
            let alive = unsafe { libc::kill(pid as i32, 0) };
            if alive != 0 {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        unsafe {
            libc::kill(pid as i32, libc::SIGKILL);
        }
    }

    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        command.args(["/PID", &pid.to_string(), "/T", "/F"]);
        #[cfg(windows)]
        hide_console_window(&mut command);
        let _ = command.stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
}

/// Gracefully terminate the process (tree) and reap the child.
pub fn kill_dsh(spawned: &mut SpawnedDsh) {
    kill_pid(spawned.pid);
    let _ = spawned.child.wait();
}
pub fn read_log_tail(log_file: &std::path::Path, cap: usize) -> String {
    match std::fs::read(log_file) {
        Ok(bytes) => {
            let s = String::from_utf8_lossy(&bytes).into_owned();
            if s.len() > cap {
                s[s.len() - cap..].to_string()
            } else {
                s
            }
        }
        Err(_) => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_node_command_has_script_prefix() {
        let cmd = DshCommand::Node {
            node: PathBuf::from("/node"),
            script: PathBuf::from("/srv/bin.js"),
        };
        let lc = LaunchCommand::from(&cmd);
        assert_eq!(lc.args_prefix, vec!["/srv/bin.js"]);
    }

    #[test]
    fn probe_times_out_on_unused_port() {
        // A long-running child that stays alive; the port is unused so a probe
        // on a silent port should hit the timeout (not the child exit).
        let mut child = Command::new("sleep").arg("60").spawn().unwrap();
        let port = crate::ports::allocate_loopback_port().unwrap();
        let outcome = probe_until_ready(
            &mut child,
            port,
            Duration::from_millis(400),
            Duration::from_millis(50),
        );
        assert!(matches!(outcome, ProbeOutcome::TimedOut));
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn probe_detects_an_open_port() {
        let mut child = Command::new("sleep").arg("60").spawn().unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        // A listener (even before accept) makes TCP connect succeed.
        let outcome = probe_until_ready(
            &mut child,
            port,
            Duration::from_secs(1),
            Duration::from_millis(50),
        );
        assert!(matches!(outcome, ProbeOutcome::Ready));
        drop(listener);
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn probe_detects_child_exit() {
        let mut child = Command::new("sh").arg("-c").arg("exit 3").spawn().unwrap();
        let port = crate::ports::allocate_loopback_port().unwrap();
        let outcome = probe_until_ready(
            &mut child,
            port,
            Duration::from_secs(2),
            Duration::from_millis(20),
        );
        match outcome {
            ProbeOutcome::Exited(status) => {
                // Some shells report the child's code; accept exit 3 (or a
                // signal-derived value) without over-asserting.
                assert!(status.code().unwrap_or(-1) == 3 || !status.success());
            }
            other => panic!("expected Exited, got {other:?}"),
        }
    }
}
