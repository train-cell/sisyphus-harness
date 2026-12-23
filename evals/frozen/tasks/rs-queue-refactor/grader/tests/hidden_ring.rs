#[path = "../src/lib.rs"]
mod app;

use app::{next_index, Ring};

#[test]
fn next_index_wraps_at_capacity() {
    assert_eq!(next_index(0, 3), 1);
    assert_eq!(next_index(2, 3), 0);
}

#[test]
fn full_ring_drops_the_oldest_value() {
    let mut ring = Ring::new(3);
    for v in [1, 2, 3, 4] {
        ring.push(v);
    }
    assert_eq!(ring.len(), 3);
    assert_eq!(ring.pop(), Some(2));
    assert_eq!(ring.pop(), Some(3));
    assert_eq!(ring.pop(), Some(4));
    assert_eq!(ring.pop(), None);
}
