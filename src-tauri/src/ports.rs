use std::net::TcpListener;

/// Bind a loopback socket on port 0, let the OS pick a free port, then return
/// and immediately release it for the child process. The host is hard-bound to
/// 127.0.0.1 so the sidecar never listens on 0.0.0.0.
///
/// Note: there is a small TOCTOU window between release and the child binding;
/// stage A accepts this (see PRD attachment A-ENG §5).
pub fn allocate_loopback_port() -> Result<u16, String> {
    let listener =
        TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("failed to bind loopback: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("failed to read bound port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_a_valid_loopback_port() {
        let port = allocate_loopback_port().expect("port should allocate");
        assert!(port > 0, "ports are 1..=65535, got {port}");
    }

    #[test]
    fn distinct_calls_give_disjoint_ports() {
        let a = allocate_loopback_port().unwrap();
        let b = allocate_loopback_port().unwrap();
        // A freshly-released port is unlikely to be handed out twice in a row.
        assert_ne!(a, b, "two allocations should normally differ");
    }
}
