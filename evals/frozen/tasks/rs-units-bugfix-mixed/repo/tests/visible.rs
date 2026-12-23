#[path = "../src/lib.rs"]
mod app;

#[test]
fn bytes_are_bytes() {
    assert_eq!(app::to_bytes("512B"), Some(512));
}
