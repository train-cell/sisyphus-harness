use desktop_core::tray::{Change, Learning, change, read_learning, words};

fn answer(raw: &str) -> serde_json::Value {
    serde_json::from_str(raw).expect("the test answer is JSON")
}

#[test]
fn the_server_answer_names_on_or_off_exactly() {
    assert_eq!(read_learning(&answer(r#"{"learning":"on"}"#)), Learning::On);
    assert_eq!(
        read_learning(&answer(r#"{"learning":"off"}"#)),
        Learning::Off
    );
}

#[test]
fn sixteen_hostile_answers_are_unknown_and_never_on() {
    let hostile = [
        r#"{"learning":"ON"}"#,
        r#"{"learning":true}"#,
        r#"{"learning":"on","extra":1}"#,
        r#""on""#,
        r#"null"#,
        r#"[]"#,
        r#"{}"#,
        r#"{"learning":"maybe"}"#,
        r#"{"Learning":"on"}"#,
        r#"{"learning":null}"#,
        r#"{"learning":"on "}"#,
        r#"{"learning":"yes"}"#,
        r#"{"learning":"1"}"#,
        r#"{"learning":"enabled"}"#,
        r#"{"learning":"off","x":null}"#,
        r#"{"learning":["on"]}"#,
    ];
    for raw in hostile {
        let state = read_learning(&answer(raw));
        assert_eq!(state, Learning::Unknown, "read {raw} as {state:?}");
        assert_ne!(words(state), "on", "showed unknown as on for {raw}");
    }
}

#[test]
fn the_words_of_the_tray_are_on_off_or_unknown() {
    assert_eq!(words(Learning::On), "on");
    assert_eq!(words(Learning::Off), "off");
    assert_eq!(words(Learning::Unknown), "unknown");
}

#[test]
fn turning_learning_on_asks_first_and_turning_it_off_goes_at_once() {
    assert_eq!(change(Learning::Off, Learning::On), Change::Ask);
    assert_eq!(change(Learning::Unknown, Learning::On), Change::Ask);
    assert_eq!(change(Learning::On, Learning::Off), Change::Apply);
    assert_eq!(change(Learning::Unknown, Learning::Off), Change::Apply);
    assert_eq!(change(Learning::On, Learning::On), Change::Apply);
}
