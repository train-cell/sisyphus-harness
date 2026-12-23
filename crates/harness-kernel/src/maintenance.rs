//! Maintenance of the store: the cleanup of content that nothing refers to any more. It runs at each start, and
//! once a day while no client is connected (decision 0002). A failed cleanup is logged, and the kernel goes on.

use std::time::Duration;

use crate::app::App;
use crate::logs;
use harness_ledger::blobs::GRACE_SECONDS;

/// How often the cleanup runs while the kernel is idle.
pub const DAILY: Duration = Duration::from_secs(24 * 60 * 60);

/// Removes the content of the store that no reference holds, past the grace. The rows go first, then their
/// files, then any file with no row. A kill in between loses no referenced content, and the next cleanup finishes.
pub fn reclaim(app: &App) {
    match app.store.blobs.reclaim(GRACE_SECONDS) {
        Ok(removed) => logs::line(
            &app.home,
            &format!("cleanup removed {} unreferenced blob(s)", removed.len()),
        ),
        Err(error) => logs::line(&app.home, &format!("cleanup failed: {}", error.message())),
    }
}
