//! Flock desktop shell: window, menu, tray, single-instance, and wiring of the
//! supervisor (DSH sidecar) lifecycle.

use std::sync::atomic::Ordering;

use tauri::{
    menu::{MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder},
    tray::TrayIconBuilder,
    AppHandle, Manager, RunEvent, WindowEvent,
};

mod commands;
mod credentials;
mod dsh_sidecar;
mod paths;
mod ports;
mod state;
mod supervisor;

pub(crate) use state::AppState;

fn build_menu(app: &tauri::App) -> tauri::Result<()> {
    let h = app.handle();

    let app_menu = SubmenuBuilder::new(h, "Flock")
        .item(&PredefinedMenuItem::about(h, None, None)?)
        .separator()
        .item(&MenuItem::with_id(h, "open-logs", "打开日志目录", true, None::<&str>)?)
        .item(&MenuItem::with_id(h, "open-dsh-web", "打开官方 DSH Web", true, None::<&str>)?)
        .separator()
        .item(&PredefinedMenuItem::quit(h, Some("退出 Flock"))?)
        .build()?;

    let edit_menu = SubmenuBuilder::new(h, "编辑")
        .item(&PredefinedMenuItem::undo(h, None)?)
        .item(&PredefinedMenuItem::redo(h, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(h, None)?)
        .item(&PredefinedMenuItem::copy(h, None)?)
        .item(&PredefinedMenuItem::paste(h, None)?)
        .item(&PredefinedMenuItem::select_all(h, None)?)
        .build()?;

    let view_menu = SubmenuBuilder::new(h, "视图")
        .item(&PredefinedMenuItem::fullscreen(h, None)?)
        .separator()
        .item(&MenuItem::with_id(h, "zoom-in", "放大", true, Some("CmdOrCtrl+Plus"))?)
        .item(&MenuItem::with_id(h, "zoom-out", "缩小", true, Some("CmdOrCtrl+-"))?)
        .item(&MenuItem::with_id(h, "zoom-reset", "实际大小", true, Some("CmdOrCtrl+0"))?)
        .separator()
        .item(&MenuItem::with_id(h, "reload", "重新加载", true, Some("CmdOrCtrl+R"))?)
        .item(&MenuItem::with_id(h, "toggle-devtools", "切换开发者工具", true, Some("CmdOrCtrl+Shift+I"))?)
        .build()?;

    let window_menu = SubmenuBuilder::new(h, "窗口")
        .item(&PredefinedMenuItem::minimize(h, None)?)
        .item(&PredefinedMenuItem::maximize(h, None)?)
        .separator()
        .item(&PredefinedMenuItem::close_window(h, None)?)
        .build()?;

    let menu = MenuBuilder::new(h)
        .items(&[&app_menu, &edit_menu, &view_menu, &window_menu])
        .build()?;

    app.set_menu(menu)?;
    Ok(())
}

fn build_tray(app: &tauri::App) -> tauri::Result<tauri::tray::TrayIcon> {
    let h = app.handle();

    let show = MenuItem::with_id(h, "tray-show", "显示 Flock", true, None::<&str>)?;
    let quit = MenuItem::with_id(h, "tray-quit", "退出", true, None::<&str>)?;
    let menu = MenuBuilder::new(h).items(&[&show, &quit]).build()?;

    TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Flock")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-show" => show_main_window(app),
            "tray-quit" => quit_via_tray(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let tauri::tray::TrayIconEvent::Click { .. } = event {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)
}

fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn quit_via_tray(app: &AppHandle) {
    stop_supervisor(app);
    app.exit(0);
}

fn stop_supervisor(app: &AppHandle) {
    let state = app.state::<AppState>();
    {
        let guard = state.supervisor.lock().unwrap();
        if let Some(sup) = guard.as_ref() {
            sup.stop();
        }
    };
}

fn zoom(app: &AppHandle, factor: f64) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let state = app.state::<AppState>();
    let mut scale = state.zoom.lock().unwrap();
    let next = if factor == 0.0 {
        1.0
    } else {
        (*scale * factor).clamp(0.5, 2.0)
    };
    *scale = next;
    let _ = window.set_zoom(next);
}

fn reload(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.navigate("index.html".parse().unwrap());
}

fn toggle_devtools(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_devtools_open() {
        window.close_devtools();
    } else {
        window.open_devtools();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_single_instance::init(|app, _argv, _cwd| {
                show_main_window(app);
            }),
        )
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::runtime_status,
            commands::retry_start,
            commands::set_api_key,
            commands::start_dsh,
            commands::open_log_dir,
            commands::quit_app,
            commands::pick_directory,
            commands::open_path,
            commands::set_window_background
        ])
        .setup(|app| {
            build_menu(app)?;
            let tray = build_tray(app)?;
            *app.state::<AppState>().tray.lock().unwrap() = Some(tray);

            // Resolve paths and store the supervisor in managed state.
            let paths = crate::paths::AppPaths::resolve(app.handle())
                .expect("failed to resolve Flock app paths");
            app.manage(paths.clone());

            let supervisor = crate::supervisor::Supervisor::new(app.handle().clone(), paths);
            // On a fresh process, repopulate the DEEPSEEK_API_KEY env mirror from
            // the credential store so the supervisor always injects the key into
            // the dsh child (window web pops the key prompt otherwise).
            crate::credentials::restore_env_from_keyring();
            let app_paths = app.state::<crate::paths::AppPaths>().inner().clone();
            let has_key = crate::credentials::is_configured(&app_paths);
            *app.state::<AppState>().supervisor.lock().unwrap() = Some(supervisor);
            if has_key {
                app.state::<AppState>()
                    .supervisor
                    .lock()
                    .unwrap()
                    .as_ref()
                    .unwrap()
                    .start();
            }
            // If no key, UI shows the key wizard.
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "zoom-in" => zoom(app, 1.1),
            "zoom-out" => zoom(app, 0.9),
            "zoom-reset" => zoom(app, 0.0),
            "reload" => reload(app),
            "toggle-devtools" => toggle_devtools(app),
            "open-logs" => {
                let state = app.state::<crate::paths::AppPaths>();
                let dir = state.logs_dir.clone();
                let _ = std::process::Command::new("open").arg(&dir).status();
            }
            "open-dsh-web" => {
                // Debug entry to the official dsh web UI (B-7), rendered in the
                // same window. Come back via the View -> Reload menu.
                if let Some(url) = app
                    .state::<AppState>()
                    .supervisor
                    .lock()
                    .unwrap()
                    .as_ref()
                    .map(|s| s.status().dsh_base_url)
                    .flatten()
                {
                    if let Some(w) = app.get_webview_window("main") {
                        if let Ok(u) = tauri::Url::parse(&url) {
                            let _ = w.navigate(u);
                        }
                    }
                }
            }
            _ => {}
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Close hides to tray; the runtime keeps running in the tray.
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Flock")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<AppState>()
                    .shutting_down
                    .store(true, Ordering::SeqCst);
                stop_supervisor(app);
            }
        });
}
