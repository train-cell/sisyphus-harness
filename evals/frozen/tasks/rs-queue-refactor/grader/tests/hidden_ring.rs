#[path = "../src/lib.rs"]
mod app;

use app::{next_index, Ring};

#[test]
fn next_index_wraps_at_capacity() {
    assert_eq!(next_index(0, 3), 1);
    assert_eq!(next_index(2, 3), 0);
}

#[test]
fn next_index_moves_one_slot_on_within_the_ring() {
    assert_eq!(next_index(1, 3), 2);
    assert_eq!(next_index(0, 1), 0);
    assert_eq!(next_index(4, 6), 5);
    assert_eq!(next_index(5, 6), 0);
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

#[test]
fn a_ring_of_one_slot_keeps_only_the_last_value() {
    let mut ring = Ring::new(1);
    ring.push(1);
    ring.push(2);
    assert_eq!(ring.len(), 1);
    assert_eq!(ring.pop(), Some(2));
    assert_eq!(ring.pop(), None);
}

#[test]
fn values_come_out_in_order_after_wrapping() {
    let mut ring = Ring::new(3);
    ring.push(1);
    ring.push(2);
    ring.push(3);
    assert_eq!(ring.pop(), Some(1));
    ring.push(4);
    ring.push(5);
    assert_eq!(ring.pop(), Some(3));
    assert_eq!(ring.pop(), Some(4));
    assert_eq!(ring.pop(), Some(5));
    assert_eq!(ring.pop(), None);
}

#[test]
fn the_oldest_values_are_dropped_in_order() {
    let mut ring = Ring::new(4);
    for v in 1..=6 {
        ring.push(v);
    }
    assert_eq!(ring.pop(), Some(3));
    assert_eq!(ring.pop(), Some(4));
    assert_eq!(ring.pop(), Some(5));
    assert_eq!(ring.pop(), Some(6));
    assert_eq!(ring.pop(), None);
}

#[test]
fn a_script_of_pushes_and_pops_gives_exact_answers() {
    let mut ring = Ring::new(2);
    ring.push(1);
    ring.push(2);
    ring.push(3);
    assert_eq!(ring.pop(), Some(2));
    assert_eq!(ring.pop(), Some(3));
    assert_eq!(ring.pop(), None);
    ring.push(4);
    assert_eq!(ring.pop(), Some(4));
}

#[test]
fn popping_an_empty_ring_is_none_again() {
    let mut ring = Ring::new(2);
    assert_eq!(ring.pop(), None);
    assert_eq!(ring.pop(), None);
    assert_eq!(ring.len(), 0);
}

#[test]
fn a_zero_slot_ring_pops_none() {
    let mut ring = Ring::new(0);
    assert_eq!(ring.pop(), None);
}

#[test]
#[should_panic]
fn a_zero_slot_ring_panics_on_push() {
    let mut ring = Ring::new(0);
    ring.push(1);
}

#[test]
fn len_counts_the_values_kept() {
    let mut ring = Ring::new(3);
    ring.push(1);
    ring.push(2);
    assert_eq!(ring.len(), 2);
    ring.push(3);
    ring.push(4);
    assert_eq!(ring.len(), 3);
    ring.pop();
    assert_eq!(ring.len(), 2);
}
