//! Shared managed state for the supervisor, commands, and the shell.

use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use crate::supervisor::Supervisor;

pub struct AppState {
    /// The supervisor, initialized in `setup`.
    pub supervisor: Mutex<Option<Supervisor>>,
    /// Set once the app is exiting; stops the supervisor restart loop.
    pub shutting_down: AtomicBool,
    /// Webview zoom scale (persisted across the session by window-state).
    pub zoom: Mutex<f64>,
    /// Keeps the tray icon alive for the process lifetime.
    pub tray: Mutex<Option<tauri::tray::TrayIcon>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            supervisor: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
            zoom: Mutex::new(1.0),
            tray: Mutex::new(None),
        }
    }
}
