//! Fault points for the kill tests (decision 0002, "Fault points").
//!
//! `HARNESS_FAULT=<name>` or `HARNESS_FAULT=<name>:<n>` makes the process kill itself with SIGKILL at
//! the n-th time (the first by default) that the code reaches the point. Only debug builds read the
//! variable; a release build never kills.

/// The fault points that the ledger owns.
pub const POINTS: &[&str] = &[
    "ledger.tx.before_commit",
    "ledger.tx.after_commit",
    "ledger.migrate.after_backup",
    "ledger.migrate.before_commit",
    "ledger.spans.before_delete",
];

/// Every fault point of this crate, in the order of the code.
#[must_use]
pub const fn points() -> &'static [&'static str] {
    POINTS
}

mod armed {
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicU64, Ordering};

    /// The point named by the environment, with the number of the visit that kills the process.
    pub struct Armed {
        pub name: String,
        pub nth: u64,
        pub seen: AtomicU64,
    }

    /// Reads `HARNESS_FAULT` once. An unknown or bad number kills nothing. A release build never reads it.
    pub fn current() -> Option<&'static Armed> {
        if !cfg!(debug_assertions) {
            return None;
        }
        static ARMED: OnceLock<Option<Armed>> = OnceLock::new();
        ARMED
            .get_or_init(|| {
                let text = std::env::var("HARNESS_FAULT").ok()?;
                let (name, nth) = match text.split_once(':') {
                    Some((name, number)) => (name.to_owned(), number.parse::<u64>().ok()?),
                    None => (text, 1),
                };
                Some(Armed {
                    name,
                    nth,
                    seen: AtomicU64::new(0),
                })
            })
            .as_ref()
    }

    impl Armed {
        /// Counts one visit of `name`; true when this visit is the one that kills.
        pub fn visit(&self, name: &str) -> bool {
            name == self.name && self.seen.fetch_add(1, Ordering::SeqCst) + 1 == self.nth
        }
    }
}

/// Kills the process with SIGKILL when `name` is the armed fault point and this is its visit. A release
/// build never kills: `armed::current` returns nothing there.
pub fn point(name: &str) {
    debug_assert!(POINTS.contains(&name), "unknown fault point {name}");
    if let Some(armed) = armed::current()
        && armed.visit(name)
    {
        use nix::sys::signal::{Signal, kill};
        use nix::unistd::Pid;
        let killed = kill(Pid::this(), Signal::SIGKILL);
        // SIGKILL cannot be caught, so a failed kill is only reported before the abort below.
        if let Err(error) = killed {
            eprintln!("fault point {name}: the kill could not be sent: {error}");
        }
        std::process::abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_names_every_point_once() {
        let mut names: Vec<&str> = points().to_vec();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), points().len());
        assert!(points().iter().all(|name| name.starts_with("ledger.")));
    }
}
