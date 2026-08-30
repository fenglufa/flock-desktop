//! Tauri commands exposed to the UI (PRD attachment §9).

use tauri::{AppHandle, State};

use tauri_plugin_dialog::{DialogExt, FilePath};

use crate::credentials;
use crate::paths::AppPaths;
use crate::state::AppState;
use crate::supervisor::{RuntimeStatus, Supervisor};

/// Run `f` with the supervisor guard held (if the supervisor is set).
fn with_supervisor<T>(
    state: &State<'_, AppState>,
    f: impl FnOnce(&Supervisor) -> T,
) -> Option<T> {
    let guard = state.supervisor.lock().unwrap();
    guard.as_ref().map(f)
}

/// Current runtime status (also delivered via events).
#[tauri::command]
pub fn runtime_status(state: State<'_, AppState>) -> RuntimeStatus {
    with_supervisor(&state, |sup| sup.status()).unwrap_or_default()
}

/// Retry from Degraded (or after setting the API key).
#[tauri::command]
pub fn retry_start(state: State<'_, AppState>) -> Result<(), String> {
    match with_supervisor(&state, |sup| {
        sup.retry();
    }) {
        Some(()) => Ok(()),
        None => Err("supervisor not initialized".to_string()),
    }
}

/// Save the API key and (re)start the runtime.
#[tauri::command]
pub fn set_api_key(
    state: State<'_, AppState>,
    paths: State<'_, AppPaths>,
    key: String,
) -> Result<(), String> {
    credentials::save_api_key(&key)?;
    // 同时把 key 持久化到 dsh 的 .credentials.yaml，避免重启用 keyring 读回不可靠时
    // 仍被要求重新输入（dsh_configured_key_exists 可从该文件判断已有 key）。
    let _ = credentials::persist_dsh_credentials(&paths.credentials_yaml, &key);
    match with_supervisor(&state, |sup| {
        sup.retry();
    }) {
        Some(()) => Ok(()),
        None => Err("supervisor not initialized".to_string()),
    }
}

/// Start the runtime without an API key ("稍后设置"). dsh web provides its own
/// key onboarding so the user can configure it later.
#[tauri::command]
pub fn start_dsh(state: State<'_, AppState>) -> Result<(), String> {
    match with_supervisor(&state, |sup| {
        sup.start_without_key();
    }) {
        Some(()) => Ok(()),
        None => Err("supervisor not initialized".to_string()),
    }
}

/// Open the logs directory in the platform file manager.
#[tauri::command]
pub fn open_log_dir(_app: AppHandle, paths: State<'_, AppPaths>) -> Result<(), String> {
    let dir = paths.logs_dir.clone();
    open_in_directory(&dir)
}

/// Pick a folder with the system directory picker ("选择项目").
/// Result is delivered through a `Channel<string>` with either a path string
/// or "null" (cancelled).
#[tauri::command]
pub fn pick_directory(app: AppHandle, channel: tauri::ipc::Channel<String>) -> Result<(), String> {
    app.dialog()
        .file()
        .set_title("选择项目 / 工作空间")
        .pick_folder(move |path| {
            let payload: Option<String> = match path {
                Some(FilePath::Path(p)) => Some(p.to_string_lossy().into_owned()),
                _ => None,
            };
            let msg = serde_json::to_string(&payload).unwrap_or_else(|_| "null".into());
            let _ = channel.send(msg);
        });
    Ok(())
}

/// Fully quit: stop the runtime then exit the app.
#[tauri::command]
pub fn quit_app(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    with_supervisor(&state, |sup| sup.stop());
    app.exit(0);
    Ok(())
}

/// Open a local file or directory with the system default application.
/// Used by the Settings page ("打开配置文件") to reveal/open `settings.yaml`.
#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    let p = std::path::PathBuf::from(path.trim());
    if !p.exists() {
        return Err(format!("路径不存在：{}", p.display()));
    }
    open_in_directory(&p)
}

/// Set the main window's background color (used by theme switching so the
/// transparent title bar matches the current light/dark theme).
/// Accepts a `#rrggbb` hex string (alpha fixed at opaque).
#[tauri::command]
pub fn set_window_background(app: AppHandle, color: String) -> Result<(), String> {
    use tauri::Manager;
    let h = color.trim().trim_start_matches('#');
    if h.len() != 6 {
        return Err(format!("invalid hex color: {color}"));
    }
    let hex = |i: usize| -> Result<u8, String> {
        u8::from_str_radix(&h[i..i + 2], 16).map_err(|_| format!("invalid hex color: {color}"))
    };
    let r = hex(0)?;
    let g = hex(2)?;
    let b = hex(4)?;
    let Some(win) = app.get_webview_window("main") else {
        return Ok(());
    };
    win.set_background_color(Some(tauri::window::Color(r, g, b, 255)))
        .map_err(|e| e.to_string())
}

/// Cross-platform "reveal directory" (Finder / Explorer / xdg-open).
fn open_in_directory(dir: &std::path::Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        let _ = Command::new("open").arg(dir).status();
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        let _ = Command::new("explorer").arg(dir).status();
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::process::Command;
        let _ = Command::new("xdg-open").arg(dir).status();
        Ok(())
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = dir;
        Err("unsupported platform".to_string())
    }
}
