use crate::case_report::report;
use app::{next_index, Ring};

pub fn cases() {
    report("next_index(0, 3)", || next_index(0, 3));
    report("next_index(2, 3)", || next_index(2, 3));
    report("next_index(1, 3)", || next_index(1, 3));
    report("next_index(0, 1)", || next_index(0, 1));
    report("next_index(4, 6)", || next_index(4, 6));
    report("next_index(5, 6)", || next_index(5, 6));
    report("next_index(7, 3)", || next_index(7, 3));
    report("next_index(5, 2)", || next_index(5, 2));
    report("next_index(3, 3)", || next_index(3, 3));
    report("next_index with index 5000000000 and capacity 4000000001", || { let index: usize = 5_000_000_000; let capacity: usize = 4_000_000_001; next_index(index, capacity) });
    report("ring of two, pushes 1 2 3, then pops", || { let mut ring = Ring::new(2); ring.push(1); ring.push(2); ring.push(3); vec![ring.pop(), ring.pop(), ring.pop()] });
    report("ring of three, pushes 1 to 4, len, then pops", || { let mut ring = Ring::new(3); for v in [1, 2, 3, 4] { ring.push(v); } let len = ring.len(); (len, vec![ring.pop(), ring.pop(), ring.pop(), ring.pop()]) });
    report("ring of three, pushes 1 2 3, a pop, pushes 4 5, then pops", || { let mut ring = Ring::new(3); ring.push(1); ring.push(2); ring.push(3); let first = ring.pop(); ring.push(4); ring.push(5); vec![first, ring.pop(), ring.pop(), ring.pop(), ring.pop()] });
    report("ring of four, pushes 1 to 6, then pops", || { let mut ring = Ring::new(4); for v in 1..=6 { ring.push(v); } vec![ring.pop(), ring.pop(), ring.pop(), ring.pop(), ring.pop()] });
    report("ring of one, pushes 1 and 2, len, then pops", || { let mut ring = Ring::new(1); ring.push(1); ring.push(2); let len = ring.len(); (len, vec![ring.pop(), ring.pop()]) });
    report("ring of zero slots, pop", || { let mut ring = Ring::new(0); ring.pop() });
    report("ring of zero slots, push 1", || { let mut ring = Ring::new(0); ring.push(1); });
    report("ring of two, two pops on an empty ring, then len", || { let mut ring = Ring::new(2); let first = ring.pop(); let second = ring.pop(); (first, second, ring.len()) });
    report("ring of three, len after pushes 1 and 2, after pushes 3 and 4, after a pop", || { let mut ring = Ring::new(3); ring.push(1); ring.push(2); let a = ring.len(); ring.push(3); ring.push(4); let b = ring.len(); ring.pop(); vec![a, b, ring.len()] });
    report("ring of two, a script of pushes and pops", || { let mut ring = Ring::new(2); let mut seen = Vec::new(); ring.push(1); seen.push(ring.pop()); ring.push(2); ring.push(3); seen.push(ring.pop()); ring.push(4); ring.push(5); ring.push(6); seen.push(ring.pop()); seen.push(ring.pop()); seen.push(ring.pop()); seen });
    report("ring of two, pushes 1 2 3, pops, a push of 4, then a pop", || { let mut ring = Ring::new(2); ring.push(1); ring.push(2); ring.push(3); let a = ring.pop(); let b = ring.pop(); let c = ring.pop(); ring.push(4); let d = ring.pop(); vec![a, b, c, d] });
    report("ring of four, pushes 1 to 6, then len", || { let mut ring = Ring::new(4); for v in 1..=6 { ring.push(v); } ring.len() });
}
