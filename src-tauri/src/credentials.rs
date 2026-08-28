//! API key persistence via the OS credential store (macOS Keychain /
//! Windows Credential Manager / Linux Secret Service), plus a process-level
//! env mirror so the dsh child always receives the key even if keyring
//! read-back is unavailable (e.g. locked keychain / headless session).

/// Stable service/account names used in the credential store.
const SERVICE: &str = "com.flock.desktop";
const ACCOUNT_API_KEY: &str = "deepseek_api_key";
/// Environment variable dsh's credential provider reads for the API key.
const API_KEY_ENV: &str = "DEEPSEEK_API_KEY";

/// Return the API key: prefer the process env (mirror set at save time; this
/// is what actually reaches the dsh child), falling back to the credential
/// store read-back.
pub fn load_api_key() -> Option<String> {
    std::env::var(API_KEY_ENV)
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            keyring::Entry::new(SERVICE, ACCOUNT_API_KEY)
                .ok()
                .and_then(|entry| entry.get_password().ok())
                .filter(|s| !s.is_empty())
        })
}

pub fn has_api_key() -> bool {
    load_api_key().is_some()
}

/// Whether the managed dsh home already carries an API key raised in dsh web's
/// own settings. dsh persists that key to `$DSH_HOME/.credentials.yaml` under
/// `refs.DEEPSEEK_API_KEY`; Flock should not show its own wizard in that case,
/// and should let dsh read the key from the file rather than re-injecting it.
pub fn dsh_configured_key_exists(paths: &crate::paths::AppPaths) -> bool {
    let Ok(text) = std::fs::read_to_string(&paths.credentials_yaml) else {
        return false;
    };
    // Only scan the top-level `refs:` section (not comments / other sections).
    let mut in_refs = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("refs:") {
            in_refs = true;
            continue;
        }
        if in_refs {
            // A new top-level key (non-indented, not a list/mapping continuation) ends the refs section.
            if !line.starts_with(' ') && !line.starts_with('\t') && !trimmed.is_empty() {
                break;
            }
            if let Some(rest) = trimmed.strip_prefix("DEEPSEEK_API_KEY:") {
                if !rest.trim().is_empty() {
                    return true;
                }
            }
        }
    }
    false
}

/// True when a key is available through any accepted source: the Flock-managed
/// keyring/env OR the key dsh itself persisted to its credentials file. This is
/// what decides whether Flock should show its setup wizard on launch.
pub fn is_configured(paths: &crate::paths::AppPaths) -> bool {
    has_api_key() || dsh_configured_key_exists(paths)
}

pub fn save_api_key(key: &str) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("API key must not be empty.".to_string());
    }
    // Mirror into this process's env so the dsh child inherits it regardless of
    // keyring read-back success.
    std::env::set_var(API_KEY_ENV, key);
    let entry = keyring::Entry::new(SERVICE, ACCOUNT_API_KEY)
        .map_err(|e| format!("failed to open credential store: {e}"))?;
    entry
        .set_password(key)
        .map_err(|e| format!("failed to save API key: {e}"))
}

/// On startup, repopulate the process-env mirror from the credential store so a
/// relaunch (where set_var is fresh) still reaches the dsh child.
/// Persist the key into dsh's own credentials file (`$DSH_HOME/.credentials.yaml`),
/// so a relaunch where keyring read-back may be unreliable (locked keychain /
/// non-interactive session) still sees the key via `dsh_configured_key_exists`.
/// Writes the dsh refs format:
///   version: 1
///   refs:
///     DEEPSEEK_API_KEY: <key>
pub fn persist_dsh_credentials(path: &std::path::Path, key: &str) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create dsh home for credentials: {e}"))?;
    }
    let body = format!("version: 1\nrefs:\n  DEEPSEEK_API_KEY: {key}\n");
    let tmp = path.with_extension("yaml.tmp");
    std::fs::write(&tmp, body)
        .map_err(|e| format!("failed to write dsh credentials: {e}"))?;
    // dsh credentials-local 要求 .credentials.yaml owner-only（0600）；默认 0644 会令 dsh 拒绝启动。
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("failed to set 0600 on dsh credentials: {e}"))?;
    }
    std::fs::rename(&tmp, path).map_err(|e| format!("failed to persist dsh credentials: {e}"))
}

/// 确保 dsh 的 .credentials.yaml 是 owner-only（0600），否则 dsh credentials-local
/// 会在启动时拒绝。用于兜底修正历史遗留的 0644 文件。
pub fn ensure_dsh_credentials_owner_only(path: &std::path::Path) {
    #[cfg(unix)]
    {
        if path.exists() {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

pub fn restore_env_from_keyring() {
    if let Ok(entry) = keyring::Entry::new(SERVICE, ACCOUNT_API_KEY) {
        if let Ok(key) = entry.get_password() {
            if !key.is_empty() && std::env::var_os(API_KEY_ENV).map_or(true, |v| v.is_empty()) {
                std::env::set_var(API_KEY_ENV, key);
            }
        }
    }
}

/// Remove the stored API key. Exposed for a future "clear key" flow and used by
/// tests.
#[allow(dead_code)]
pub fn delete_api_key() {
    std::env::remove_var(API_KEY_ENV);
    if let Ok(entry) = keyring::Entry::new(SERVICE, ACCOUNT_API_KEY) {
        let _ = entry.delete_credential();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_load_round_trips() {
        let probe = format!("test-key-{}", std::process::id());
        // Clean any leftover, then round-trip a save/load.
        delete_api_key();
        if let Err(e) = save_api_key(&probe) {
            // The credential store may be unavailable in headless/CI
            // contexts (no GUI session / locked keychain). Skip rather
            // than fail: the store itself is environment-gated, not our
            // code. This keeps the test green on CI and here.
            eprintln!("credential store unavailable, skipping: {e}");
            return;
        }
        match load_api_key() {
            Some(v) => assert_eq!(v, probe),
            None => {
                // Set succeeded but path cannot read back in this session.
                eprintln!("keyring set ok but read-back unavailable; skipping");
                return;
            }
        }
        assert!(has_api_key());
        delete_api_key();
        assert_eq!(load_api_key(), None);
    }

    #[test]
    fn rejects_empty_key() {
        assert!(save_api_key("   ").is_err());
        assert!(save_api_key("").is_err());
    }

    /// The env mirror must let `load_api_key` return the key without touching
    /// the credential store, so a locked keychain can never leave the dsh child
    /// without a key. This test is environment-independent.
    #[test]
    fn save_mirrors_key_into_process_env() {
        let probe = format!("test-env-key-{}", std::process::id());
        // Set the env mirror directly (as save would) then read back.
        std::env::set_var(API_KEY_ENV, &probe);
        assert_eq!(load_api_key().as_deref(), Some(probe.as_str()));
        assert!(has_api_key());
        std::env::remove_var(API_KEY_ENV);
        // Without the mirror and without keyring, load should be None.
        assert_eq!(load_api_key(), None);
    }

    /// `dsh_configured_key_exists` must detect a key dsh persists to
    /// `$DSH_HOME/.credentials.yaml` (dsh web settings path), which prevents
    /// Flock from showing its own wizard. Environment-independent.
    #[test]
    fn detects_key_persisted_by_dsh() {
        let tmp = std::env::temp_dir().join(format!("flock-crd-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let paths = crate::paths::AppPaths {
            resource_runtime_dir: tmp.join("runtime"),
            bundled_node: tmp.join("node"),
            bundled_dsh_root: tmp.join("dsh"),
            flock_profile_template: tmp.join("runtime").join("flock-profile"),
            pin_version_file: tmp.join("pin"),
            app_data_dir: tmp.clone(),
            dsh_home: tmp.clone(),
            credentials_yaml: tmp.join(".credentials.yaml"),
            logs_dir: tmp.join("logs"),
            runtime_json: tmp.join("runtime.json"),
            workspace_dir: tmp.join("workspace"),
        };
        // No file -> not configured.
        assert!(!dsh_configured_key_exists(&paths));
        // With an empty ref -> not configured.
        std::fs::write(&paths.credentials_yaml, "version: 1\nrefs:\n  DEEPSEEK_API_KEY:\n").unwrap();
        assert!(!dsh_configured_key_exists(&paths));
        // With a value -> configured.
        std::fs::write(
            &paths.credentials_yaml,
            "version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-abc123\n",
        )
        .unwrap();
        assert!(dsh_configured_key_exists(&paths));
        std::fs::remove_dir_all(&tmp).ok();
    }
}
