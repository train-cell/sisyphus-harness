//! The clock of one kernel: that of the machine. For a debug build a test can move it on, with a number of milliseconds in the file that
//! `HARNESS_CLOCK` names, so that a month passes in a minute. A release build has no such thing.

use harness_ledger::{Clock, SystemClock};
use std::path::PathBuf;
use std::sync::Arc;

/// The clock of the ledger, for the store, which counts in seconds.
pub struct InSeconds(pub Arc<dyn Clock>);

impl harness_store::Clock for InSeconds {
    fn now_unix(&self) -> i64 {
        self.0.now_ms().div_euclid(1000)
    }
}

struct Moved {
    file: PathBuf,
}

impl Clock for Moved {
    fn now_ms(&self) -> i64 {
        let by = std::fs::read_to_string(&self.file)
            .ok()
            .and_then(|text| text.trim().parse().ok());
        SystemClock.now_ms().saturating_add(by.unwrap_or(0))
    }
}

#[must_use]
pub fn of_this_build() -> Arc<dyn Clock> {
    if cfg!(debug_assertions)
        && let Some(file) = std::env::var_os("HARNESS_CLOCK")
    {
        return Arc::new(Moved { file: file.into() });
    }
    Arc::new(SystemClock)
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_store::Clock as _;

    #[test]
    fn a_moved_clock_goes_on_from_the_time_of_the_machine() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("clock");
        let clock = Arc::new(Moved { file: file.clone() });
        let day = 24 * 60 * 60 * 1000;
        for (text, by) in [
            ("", 0),
            ("86400000\n", day),
            ("-86400000", -day),
            ("αύριο", 0),
        ] {
            std::fs::write(&file, text).unwrap();
            let gone = clock.now_ms() - SystemClock.now_ms() - by;
            assert!(gone.abs() < 5_000, "{text}: {gone}");
        }
        let seconds = InSeconds(Arc::clone(&clock) as Arc<dyn Clock>).now_unix();
        assert!((seconds - clock.now_ms() / 1000).abs() <= 1);
    }
}
