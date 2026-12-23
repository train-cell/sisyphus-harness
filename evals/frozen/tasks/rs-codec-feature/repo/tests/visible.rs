#[path = "../src/lib.rs"]
mod app;

#[test]
fn encodes_runs() {
    assert_eq!(app::rle_encode("aaab"), "3a1b");
}
