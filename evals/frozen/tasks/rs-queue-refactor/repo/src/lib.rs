//! A fixed-size ring buffer of integers.

pub struct Ring {
    slots: Vec<i32>,
    head: usize,
    len: usize,
}

impl Ring {
    pub fn new(capacity: usize) -> Self {
        Ring { slots: vec![0; capacity], head: 0, len: 0 }
    }

    pub fn push(&mut self, value: i32) {
        let capacity = self.slots.len();
        let tail = (self.head + self.len) % capacity;
        if self.len < capacity {
            self.slots[tail] = value;
            self.len += 1;
        } else {
            self.slots[self.head] = value;
            self.head = (self.head + 1) % capacity;
        }
    }

    pub fn pop(&mut self) -> Option<i32> {
        if self.len == 0 {
            return None;
        }
        let value = self.slots[self.head];
        self.head = (self.head + 1) % self.slots.len();
        self.len -= 1;
        Some(value)
    }

    pub fn len(&self) -> usize {
        self.len
    }
}
