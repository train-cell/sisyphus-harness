use desktop_core::child::{ChildError, read_code, read_start};

#[test]
fn a_start_line_with_its_address_is_read() {
    let start = read_start(r#"{"url":"http://127.0.0.1:8123/"}"#).expect("a valid start line");
    assert_eq!(start.origin.port(), 8123);
    assert_eq!(start.code, None);
}

#[test]
fn a_start_line_with_a_code_is_read() {
    let start = read_start(r#"{"url":"http://127.0.0.1:8123/","code":"ABCD-2345"}"#)
        .expect("a valid start line");
    assert_eq!(start.code.as_deref(), Some("ABCD-2345"));
}

#[test]
fn a_code_line_is_read() {
    assert_eq!(
        read_code(r#"{"code":"WXYZ-7K3P"}"#).expect("a valid code line"),
        "WXYZ-7K3P"
    );
}

#[test]
fn an_error_line_says_what_was_refused() {
    let line =
        r#"{"error":{"code":"ERR_PROTOCOL_VERSION","message":"other version","exit_code":6}}"#;
    assert_eq!(
        read_start(line),
        Err(ChildError::Refused {
            code: "ERR_PROTOCOL_VERSION".to_string(),
            exit_code: 6
        })
    );
}

#[test]
fn sixteen_hostile_start_lines_are_refused() {
    let long = format!(
        r#"{{"url":"http://127.0.0.1:8123/","pad":"{}"}}"#,
        "a".repeat(5000)
    );
    let hostile = [
        "".to_string(),
        "not json".to_string(),
        "[]".to_string(),
        r#"{"url":"http://localhost:8123/"}"#.to_string(),
        r#"{"url":"http://127.0.0.1:8123/","token":"x"}"#.to_string(),
        "{}".to_string(),
        r#"{"url":"http://127.0.0.1:8123/","code":"abcd-2345"}"#.to_string(),
        r#"{"url":"http://127.0.0.1:8123/","code":"ABCD2345"}"#.to_string(),
        r#"{"url":"http://127.0.0.1:8123/","code":null}"#.to_string(),
        r#"{"url":"http://127.0.0.1:8123/","code":5}"#.to_string(),
        r#"{"url":5}"#.to_string(),
        r#"{"url":"http://127.0.0.1:8123/?x=1"}"#.to_string(),
        r#"{"url":"http://127.0.0.1:8123/#code=ABCD-2345"}"#.to_string(),
        long,
        r#"{"error":"boom"}"#.to_string(),
        r#"{"url":"http://127.0.0.1:8123/"} trailing"#.to_string(),
    ];
    for line in hostile {
        assert!(read_start(&line).is_err(), "accepted {line:?}");
    }
}

#[test]
fn sixteen_hostile_code_lines_are_refused() {
    let long = format!(r#"{{"code":"{}"}}"#, "A".repeat(5000));
    let hostile = [
        r#"{"code":"abcd-2345"}"#.to_string(),
        r#"{"code":"ABCD-2345","x":1}"#.to_string(),
        r#"{"code":""}"#.to_string(),
        r#"{"url":"http://127.0.0.1:8123/"}"#.to_string(),
        r#"{"code":"ABCD-23456"}"#.to_string(),
        r#"{"code":"ABCD-234"}"#.to_string(),
        r#"{"code":["ABCD-2345"]}"#.to_string(),
        "ABCD-2345".to_string(),
        r#"{"code":"ABCD-2345"}{"code":"WXYZ-7K3P"}"#.to_string(),
        "".to_string(),
        "\n".to_string(),
        r#"{"code":"ABCD 2345"}"#.to_string(),
        r#"{"code":"ABCD-2345\u0000"}"#.to_string(),
        r#"{"code":"ÄBCD-2345"}"#.to_string(),
        r#"{"code":"ABCD-2345"}junk"#.to_string(),
        long,
    ];
    for line in hostile {
        assert!(read_code(&line).is_err(), "accepted {line:?}");
    }
}
