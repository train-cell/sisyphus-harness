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
    assert_eq!(app::parse_seconds("0s"), Ok(0));
}

#[test]
fn bad_input_is_an_error() {
    assert!(app::parse_seconds("10x").is_err());
    assert!(app::parse_seconds("45").is_err());
    assert!(app::parse_seconds("m5s").is_err());
}
