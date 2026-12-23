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

#[test]
fn peek_with_one_item_gives_that_item() {
    let mut s = app::Stack::new();
    s.push(7);
    assert_eq!(s.peek(), Some(&7));
    assert_eq!(s.len(), 1);
}

#[test]
fn the_top_is_the_item_pushed_last() {
    let mut s = app::Stack::new();
    s.push(1);
    s.push(2);
    s.push(3);
    assert_eq!(s.peek(), Some(&3));
    s.push(4);
    assert_eq!(s.peek(), Some(&4));
    assert_eq!(s.len(), 4);
}

#[test]
fn pop_still_returns_the_top_after_peek() {
    let mut s = app::Stack::new();
    s.push(1);
    s.push(2);
    s.push(3);
    assert_eq!(s.peek(), Some(&3));
    assert_eq!(s.pop(), Some(3));
    assert_eq!(s.peek(), Some(&2));
    assert_eq!(s.pop(), Some(2));
    assert_eq!(s.pop(), Some(1));
    assert_eq!(s.peek(), None);
}

#[test]
fn text_items_are_borrowed_and_kept() {
    let mut s: app::Stack<String> = app::Stack::new();
    s.push("α".to_string());
    s.push("β".to_string());
    assert_eq!(s.peek(), Some(&"β".to_string()));
    assert_eq!(s.len(), 2);
}

#[test]
fn peek_after_all_items_are_popped_is_none() {
    let mut s = app::Stack::new();
    s.push(5);
    assert_eq!(s.pop(), Some(5));
    assert_eq!(s.peek(), None);
    s.push(6);
    assert_eq!(s.peek(), Some(&6));
}

#[test]
fn repeated_peeks_give_the_same_answer() {
    let mut s = app::Stack::new();
    s.push(5);
    assert_eq!(s.peek(), Some(&5));
    assert_eq!(s.peek(), Some(&5));
    assert_eq!(s.len(), 1);
}

#[test]
fn greek_chars_come_off_in_order() {
    let mut s = app::Stack::new();
    s.push('α');
    s.push('β');
    s.push('γ');
    assert_eq!(s.peek(), Some(&'γ'));
    assert_eq!(s.pop(), Some('γ'));
    assert_eq!(s.peek(), Some(&'β'));
}

#[test]
fn every_pushed_item_is_kept() {
    let mut s = app::Stack::new();
    for v in 0..12 {
        s.push(v);
    }
    assert_eq!(s.len(), 12);
    assert_eq!(s.peek(), Some(&11));
    for v in (0..12).rev() {
        assert_eq!(s.pop(), Some(v));
    }
    assert_eq!(s.pop(), None);
}
