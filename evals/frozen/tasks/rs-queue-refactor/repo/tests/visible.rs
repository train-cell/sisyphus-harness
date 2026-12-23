#[path = "../src/lib.rs"]
mod app;

#[test]
fn push_then_pop() {
    let mut ring = app::Ring::new(2);
    ring.push(1);
    assert_eq!(ring.pop(), Some(1));
}
