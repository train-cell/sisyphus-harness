#[path = "../src/lib.rs"]
mod app;

#[test]
fn peek_returns_the_top_without_removing_it() {
    let mut s = app::Stack::new();
    s.push(1);
    s.push(2);
    assert_eq!(s.peek(), Some(&2));
    assert_eq!(s.len(), 2);
}

#[test]
fn peek_on_empty_is_none() {
    let s: app::Stack<i32> = app::Stack::new();
    assert_eq!(s.peek(), None);
}
