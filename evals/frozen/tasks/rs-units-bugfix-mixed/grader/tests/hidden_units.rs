#[path = "../src/lib.rs"]
mod app;

#[test]
fn kilobytes_and_megabytes_are_binary() {
    assert_eq!(app::to_bytes("2KB"), Some(2048));
    assert_eq!(app::to_bytes("3KB"), Some(3072));
    assert_eq!(app::to_bytes("1MB"), Some(1_048_576));
}

#[test]
fn bad_input_is_none() {
    assert_eq!(app::to_bytes("5GB"), None);
    assert_eq!(app::to_bytes("xKB"), None);
    assert_eq!(app::to_bytes("3"), None);
    assert_eq!(app::to_bytes("KB"), None);
}
