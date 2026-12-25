//! The line protocol of `contract-check`: the same result lines as the Python and TypeScript tools.

use harness_protocol::check::{check_line, run};

#[test]
fn results_for_the_refusal_cases() {
    assert_eq!(
        check_line(br#"{"type":"Nope","value":1}"#),
        r#"{"code":"ERR_UNKNOWN_TYPE","ok":false,"path":""}"#
    );
    assert_eq!(
        check_line(b"[1]"),
        r#"{"code":"ERR_SCHEMA_TYPE","ok":false,"path":""}"#
    );
    assert_eq!(
        check_line(br#"{"value":1}"#),
        r#"{"code":"ERR_SCHEMA_REQUIRED","ok":false,"path":""}"#
    );
    assert_eq!(
        check_line(br#"{"type":5,"value":1}"#),
        r#"{"code":"ERR_SCHEMA_TYPE","ok":false,"path":"/type"}"#
    );
    assert_eq!(
        check_line(b"\xff\xfe"),
        r#"{"code":"ERR_JSON_UNICODE","ok":false,"path":""}"#
    );
}

#[test]
fn blank_lines_are_skipped() {
    let lines = run(b"\n  \t\r\n{\"type\":\"Nope\",\"value\":1}\n");
    assert_eq!(
        lines,
        vec![r#"{"code":"ERR_UNKNOWN_TYPE","ok":false,"path":""}"#.to_owned()]
    );
}
