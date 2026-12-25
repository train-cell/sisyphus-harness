#[path = "../src/lib.rs"]
mod app;

#[test]
fn push_then_pop() {
    let mut s = app::Stack::new();
    s.push(1);
    assert_eq!(s.pop(), Some(1));
}
