#[path = "../src/lib.rs"]
mod app;

#[test]
fn host_before_a_path() {
    assert_eq!(app::host_of("https://example.com/docs"), Some("example.com"));
}
