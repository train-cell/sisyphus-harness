use crate::case_report::report;
use app::Stack;

struct Plain(u8);

fn filled<T>(items: impl IntoIterator<Item = T>) -> Stack<T> {
    let mut stack = Stack::new();
    for item in items {
        stack.push(item);
    }
    stack
}

pub fn cases() {
    report("empty stack, peek and len", || {
        let stack: Stack<i32> = Stack::new();
        (stack.peek().copied(), stack.len())
    });
    report("one item, peek and len", || {
        let stack = filled([7]);
        (stack.peek().copied(), stack.len())
    });
    report("two items, peek and len", || {
        let stack = filled([1, 2]);
        (stack.peek().copied(), stack.len())
    });
    report("three unsorted items, peek and len", || {
        let stack = filled([3, 9, 5]);
        (stack.peek().copied(), stack.len())
    });
    report("three equal peeks", || {
        let stack = filled([4, 5]);
        [
            stack.peek().copied(),
            stack.peek().copied(),
            stack.peek().copied(),
        ]
    });
    report("peek between pushes", || {
        let mut stack = filled([1, 2, 3]);
        let before = stack.peek().copied();
        stack.push(4);
        (before, stack.peek().copied(), stack.len())
    });
    report("peek and pop in turn", || {
        let mut stack = filled([1, 2, 3]);
        let mut seen = Vec::new();
        for _ in 0..4 {
            seen.push((stack.peek().copied(), stack.pop(), stack.len()));
        }
        seen
    });
    report("peek after the last pop and a new push", || {
        let mut stack = filled([5]);
        let popped = stack.pop();
        let nothing = stack.peek().copied();
        stack.push(6);
        (popped, nothing, stack.peek().copied())
    });
    report("texts", || {
        let stack = filled(["α".to_string(), "β".to_string()]);
        (stack.peek().cloned(), stack.len())
    });
    report("Greek letters, peek and pop", || {
        let mut stack = filled(['α', 'β', 'γ']);
        (stack.peek().copied(), stack.pop(), stack.peek().copied())
    });
    report("items that cannot be copied or cloned", || {
        let stack = filled([Plain(1), Plain(2)]);
        stack.peek().map(|item| item.0)
    });
    report("twelve items, all popped", || {
        let mut stack = filled(0..12);
        let top = stack.peek().copied();
        let popped: Vec<Option<i32>> = (0..13).map(|_| stack.pop()).collect();
        (top, popped, stack.len())
    });
}
