use desktop_core::bridge::{BridgeError, COMMANDS, check_call};

#[test]
fn the_table_of_native_commands_is_empty_because_the_page_needs_none() {
    assert!(
        COMMANDS.is_empty(),
        "the page needs no native command: {COMMANDS:?}"
    );
}

#[test]
fn sixteen_hostile_calls_are_refused_by_the_table() {
    let long = "a".repeat(10_000);
    let hostile = [
        "",
        "read_file",
        "__TAURI__",
        "tauri:invoke",
        "../etc",
        "open_terminal",
        "shell_exec",
        "kernel.call",
        "ledger_read",
        "plugin:shell|execute",
        "window.close",
        "get_secret",
        " read_file",
        "READ_FILE",
        "a\u{0}b",
        long.as_str(),
    ];
    for name in hostile {
        assert_eq!(
            check_call(name),
            Err(BridgeError::NotInTable),
            "accepted {name:?}"
        );
    }
}
