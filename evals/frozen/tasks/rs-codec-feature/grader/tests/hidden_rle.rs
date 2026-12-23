#[path = "../src/lib.rs"]
mod app;

#[test]
fn decodes_runs() {
    assert_eq!(app::rle_decode("3a1b"), Some("aaab".to_string()));
}

#[test]
fn round_trips() {
    for text in ["hello  world", "aaaaa", "x", ""] {
        assert_eq!(app::rle_decode(&app::rle_encode(text)), Some(text.to_string()));
    }
}

#[test]
fn malformed_input_is_none() {
    assert_eq!(app::rle_decode("3"), None);
    assert_eq!(app::rle_decode("a"), None);
}
