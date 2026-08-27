use std::path::PathBuf;

use tauri::{AppHandle, Manager};

/// Flock application paths. Bundled runtime lives in the (read-only) install;
/// every writable file lives under the per-user app data directory.
#[derive(Clone)]
pub struct AppPaths {
    // Install (read-only)
    pub resource_runtime_dir: PathBuf, // .../resources/runtime
    pub bundled_node: PathBuf,         // runtime/node or node.exe
    pub bundled_dsh_root: PathBuf,     // runtime/dsh (node_modules/@deepseek-ai/dsh)
    pub flock_profile_template: PathBuf, // runtime/flock-profile (self-contained, staged)
    pub pin_version_file: PathBuf,     // runtime/pin-dsh-version.txt (optional)

    // User data (writable)
    pub app_data_dir: PathBuf,     // .../Flock/
    pub dsh_home: PathBuf,         // .../Flock/dsh-home/
    pub credentials_yaml: PathBuf, // .../Flock/dsh-home/.credentials.yaml
    pub logs_dir: PathBuf,         // .../Flock/logs/
    pub runtime_json: PathBuf,     // .../Flock/runtime.json
    pub workspace_dir: PathBuf,    // .../Flock/workspace/  (child process cwd)
}

impl AppPaths {
    /// Resolve every path from Tauri's directory API and ensure the writable
    /// directories exist. Never hard-code a dev-machine absolute path.
    pub fn resolve(app: &AppHandle) -> Result<Self, String> {
        // Tauri's app_data_dir is keyed by the bundle identifier; the PRD
        // (§9.3) mandates a human-readable "Flock" directory. We take the
        // parent (the shared per-user data root) and append "Flock".
        let default_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("failed to resolve app data directory: {e}"))?;
        let app_data_dir = default_dir
            .parent()
            .map(|p| p.join("Flock"))
            .unwrap_or_else(|| default_dir.join("Flock"));

        let resource_runtime_dir = app
            .path()
            .resource_dir()
            .map_err(|e| format!("failed to resolve resource directory: {e}"))?
            .join("runtime");

        // Stage A bundles a standalone node binary named `node` (or `node.exe`
        // on Windows) plus the dsh package under runtime/dsh/node_modules.
        let node = resource_runtime_dir.join("node");
        let node_exe = resource_runtime_dir.join("node.exe");
        let bundled_node = if node.exists() { node } else { node_exe };
        let bundled_dsh_root = resource_runtime_dir.join("dsh");
        let flock_profile_template = resource_runtime_dir.join("flock-profile");
        let pin_version_file = resource_runtime_dir.join("pin-dsh-version.txt");

        let dsh_home = app_data_dir.join("dsh-home");
        let credentials_yaml = dsh_home.join(".credentials.yaml");
        let logs_dir = app_data_dir.join("logs");
        let runtime_json = app_data_dir.join("runtime.json");
        let workspace_dir = app_data_dir.join("workspace");

        for dir in [&dsh_home, &logs_dir, &workspace_dir] {
            std::fs::create_dir_all(dir)
                .map_err(|e| format!("failed to create app data dir {}: {e}", dir.display()))?;
        }

        Ok(Self {
            resource_runtime_dir,
            bundled_node,
            bundled_dsh_root,
            flock_profile_template,
            pin_version_file,
            app_data_dir,
            dsh_home,
            credentials_yaml,
            logs_dir,
            runtime_json,
            workspace_dir,
        })
    }
}

/// Payload of `runtime.json` (stage B reads this to reach the DSH sidecar).
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct RuntimeInfo {
    pub dsh_port: u16,
    pub dsh_base: String,
    pub dsh_version: String,
    pub started_at: String,
    pub pid: u32,
}

/// Atomically write `runtime.json`. The temp-file + rename keeps readers from
/// ever observing a truncated file.
pub fn write_runtime_json(path: &std::path::Path, info: &RuntimeInfo) -> Result<(), String> {
    let json = serde_json::to_string_pretty(info)
        .map_err(|e| format!("failed to serialize runtime.json: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| format!("failed to write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("failed to move {}: {e}", path.display()))?;
    Ok(())
}

/// Remove `runtime.json` so a stopped/old port is never handed to stage B.
pub fn clear_runtime_json(path: &std::path::Path) {
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_file(path.with_extension("json.tmp"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_json_round_trips() {
        let path = std::env::temp_dir().join(format!("flock-runtime-{}.json", std::process::id()));
        let info = RuntimeInfo {
            dsh_port: 52341,
            dsh_base: "http://127.0.0.1:52341".into(),
            dsh_version: "0.1.0-rc.7".into(),
            started_at: "2026-08-26T03:00:00Z".into(),
            pid: 12345,
        };
        write_runtime_json(&path, &info).expect("runtime.json should write");
        let text = std::fs::read_to_string(&path).expect("runtime.json should exist");
        let parsed: RuntimeInfo = serde_json::from_str(&text).expect("runtime.json should parse");
        assert_eq!(parsed.dsh_port, 52341);
        assert_eq!(parsed.dsh_base, "http://127.0.0.1:52341");
        assert_eq!(parsed.pid, 12345);

        clear_runtime_json(&path);
        assert!(!path.exists(), "runtime.json should be removed on clear");
    }

    #[test]
    fn workspace_dir_is_absolute_and_named() {
        // Direct path construction (independent of Tauri) for the naming rule.
        let data = std::env::temp_dir().join("Flock");
        assert!(data.join("workspace").is_absolute());
        assert_eq!(data.join("workspace").file_name().unwrap(), "workspace");
    }

    #[test]
    fn app_data_dir_derives_human_readable_flock_name() {
        // Simulate Tauri keying app_data_dir by the bundle identifier, then
        // verify our derivation produces "<root>/Flock" as the PRD requires.
        let root = std::env::temp_dir();
        let identifier_dir = root.join("com.flock.desktop");
        let derived = identifier_dir
            .parent()
            .map(|p| p.join("Flock"))
            .unwrap_or_else(|| identifier_dir.join("Flock"));
        assert_eq!(derived, root.join("Flock"));
        assert_ne!(
            derived.file_name().unwrap().to_string_lossy(),
            "com.flock.desktop"
        );
    }
}
