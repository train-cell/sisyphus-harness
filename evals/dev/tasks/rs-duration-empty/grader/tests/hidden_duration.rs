#[path = "../src/lib.rs"]
mod app;

#[test]
fn an_empty_text_is_an_error() {
    assert_eq!(app::parse_seconds(""), Err("empty duration".to_string()));
}

#[test]
fn minutes_and_seconds_add_up() {
    assert_eq!(app::parse_seconds("2m"), Ok(120));
    assert_eq!(app::parse_seconds("1m5s"), Ok(65));
    assert_eq!(app::parse_seconds("10m10s"), Ok(610));
    assert_eq!(app::parse_seconds("3s"), Ok(3));
}

#[test]
fn zero_is_a_duration_and_not_an_empty_one() {
    assert_eq!(app::parse_seconds("0s"), Ok(0));
    assert_eq!(app::parse_seconds("0m"), Ok(0));
    assert_eq!(app::parse_seconds("00s"), Ok(0));
}

#[test]
fn a_number_without_a_unit_says_missing_unit() {
    assert_eq!(app::parse_seconds("45"), Err("missing unit".to_string()));
    assert_eq!(app::parse_seconds("1m5"), Err("missing unit".to_string()));
}

#[test]
fn a_unit_without_a_number_keeps_its_message() {
    assert_eq!(app::parse_seconds("m5s"), Err("no number before m".to_string()));
    assert_eq!(app::parse_seconds("m"), Err("no number before m".to_string()));
    assert_eq!(app::parse_seconds("1mm"), Err("no number before m".to_string()));
}

#[test]
fn an_unknown_unit_keeps_its_message() {
    assert_eq!(app::parse_seconds("10x"), Err("unknown unit x".to_string()));
    assert_eq!(app::parse_seconds("5h"), Err("unknown unit h".to_string()));
}

#[test]
fn greek_text_is_an_error_and_never_a_panic() {
    assert_eq!(app::parse_seconds("δευτερόλεπτα"), Err("no number before δ".to_string()));
    assert_eq!(app::parse_seconds("5δ"), Err("unknown unit δ".to_string()));
}

#[test]
fn repeated_calls_do_not_add_up() {
    assert_eq!(app::parse_seconds("2m"), Ok(120));
    assert_eq!(app::parse_seconds("2m"), Ok(120));
    assert_eq!(app::parse_seconds("5s"), Ok(5));
}

#[test]
fn a_table_of_inputs_gives_exact_answers() {
    let good: &[(&str, u64)] = &[
        ("1s", 1),
        ("59s", 59),
        ("1m", 60),
        ("1m59s", 119),
        ("2m0s", 120),
        ("12m12s", 732),
        ("3m45s", 225),
        ("100s", 100),
        ("0m", 0),
    ];
    for (text, want) in good {
        assert_eq!(app::parse_seconds(text), Ok(*want), "input {text:?}");
    }
    let bad: &[(&str, &str)] = &[
        ("", "empty duration"),
        ("45", "missing unit"),
        ("1m5", "missing unit"),
        ("m5s", "no number before m"),
        ("10x", "unknown unit x"),
        ("5h", "unknown unit h"),
    ];
    for (text, want) in bad {
        assert_eq!(app::parse_seconds(text), Err(want.to_string()), "input {text:?}");
    }
}

#[test]
fn a_bad_number_is_an_error_and_not_a_panic() {
    assert!(app::parse_seconds("99999999999999999999999s").is_err());
}

#[test]
fn a_text_of_spaces_is_not_an_empty_duration() {
    assert_eq!(app::parse_seconds("   "), Err("no number before  ".to_string()));
    assert_eq!(app::parse_seconds(" 5s"), Err("no number before  ".to_string()));
    assert_eq!(app::parse_seconds("5 s"), Err("unknown unit  ".to_string()));
}

#[test]
fn a_capital_unit_and_an_underscore_are_not_accepted() {
    assert_eq!(app::parse_seconds("5S"), Err("unknown unit S".to_string()));
    assert_eq!(app::parse_seconds("1_0s"), Err("unknown unit _".to_string()));
}
