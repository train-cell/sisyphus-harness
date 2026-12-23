//! Random IDs for records that the ledger creates. Tests use a counter, so their IDs are repeatable.

use std::sync::atomic::{AtomicU64, Ordering};

/// Source of new record IDs. Every ID starts with the prefix and a dash, and follows the protocol
/// `Id` pattern (letters, digits and `_.:-`, at most 128 characters).
pub trait IdSource: Send + Sync {
    /// A new ID for a record of the given kind, for example `run` or `effect`.
    fn next_id(&self, prefix: &str) -> String;
}

/// IDs from the operating system's random generator.
#[derive(Debug, Default, Clone, Copy)]
pub struct RandomIds;

impl IdSource for RandomIds {
    fn next_id(&self, prefix: &str) -> String {
        let value: u128 = rand::random();
        format!("{prefix}-{value:032x}")
    }
}

/// IDs that count up: `run-000001`, `run-000002`, and so on, shared by all prefixes.
#[derive(Debug, Default)]
pub struct FixedIds {
    next: AtomicU64,
}

impl FixedIds {
    /// A source whose first ID ends with 000001.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            next: AtomicU64::new(0),
        }
    }
}

impl IdSource for FixedIds {
    fn next_id(&self, prefix: &str) -> String {
        let number = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        format!("{prefix}-{number:06}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_ids_count_up_across_prefixes() {
        let ids = FixedIds::new();
        assert_eq!(ids.next_id("run"), "run-000001");
        assert_eq!(ids.next_id("effect"), "effect-000002");
    }

    #[test]
    fn random_ids_are_distinct_and_valid_protocol_ids() {
        let ids = RandomIds;
        let first = ids.next_id("run");
        let second = ids.next_id("run");
        assert_ne!(first, second);
        assert!(first.starts_with("run-"));
        assert!(first.len() <= 128);
    }
}
