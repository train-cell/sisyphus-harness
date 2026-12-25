//! What of the accounts does not read (plan §4 rule 9). Everything goes on without it, and the owner hears of it (`kernel.health`, the doctor).

use super::open_pause;
use crate::error::Result;
use crate::ledger::Ledger;

/// Something that was stored and does not read any more.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Damage {
    /// The harness still waits, and only nobody can say since when or because of which month.
    Pause,
}

/// All of it, as it stands now. What the owner has put in order is not named again.
pub fn damage(ledger: &Ledger) -> Result<Vec<Damage>> {
    ledger.read(|connection| {
        let pause = open_pause(connection)?.filter(super::Pause::is_damaged);
        Ok(pause.map(|_| Damage::Pause).into_iter().collect())
    })
}
