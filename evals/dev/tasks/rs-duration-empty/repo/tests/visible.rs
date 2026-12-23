#[path = "../src/lib.rs"]
mod app;

#[test]
fn one_minute_thirty_seconds() {
    assert_eq!(app::parse_seconds("1m30s"), Ok(90));
}
