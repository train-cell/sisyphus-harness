//! A word of the gate for the tests that need an accepted change. A whole trial has some thousand attempts and takes an hour, and only the
//! kernel writes down what the gate says about it (decision 0002, "The gate of a change"). The word goes through the function of the kernel,
//! and gets its mark with the key from the vault of the home. No package has this program: it can do nothing without the passphrase, and
//! whoever has that has the key.
//!
//! Usage: `word-probe <app home> <passphrase file>`, with a word (`gate_decision/1`) on stdin. Without one it only makes the vault with its
//! key, for a kernel that starts afterwards. Exit status: 0 done, 2 bad words, 3 refused.

use harness_kernel::word;
use harness_ledger::{Ledger, RandomIds, SystemClock};
use harness_trust::approvals::{ApprovalKey, Approvals, MemoryApprovals, MemoryDevices};
use harness_trust::secrets::{Cost, Secret, VaultStore};
use serde_json::Value;
use std::error::Error;
use std::io::Read;
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;

fn main() -> ExitCode {
    let mut text = String::new();
    let words: Vec<String> = std::env::args().skip(1).collect();
    let is_read = std::io::stdin().read_to_string(&mut text).is_ok();
    let ([home, passphrase], true) = (words.as_slice(), is_read) else {
        eprintln!(
            "usage: word-probe <app home> <passphrase file>, with a word of the gate on stdin"
        );
        return ExitCode::from(2);
    };
    match write(Path::new(home), Path::new(passphrase), &text) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("word-probe: {error}");
            ExitCode::from(3)
        }
    }
}

fn write(home: &Path, passphrase: &Path, said: &str) -> Result<(), Box<dyn Error>> {
    let secret = Secret::new(std::fs::read(passphrase)?)?;
    // The least that a vault may cost: a test opens one often.
    let vault = VaultStore::open_with(&home.join("secrets/vault.enc"), &secret, Cost::LOWEST)?;
    let approvals = Approvals::new(
        Arc::new(MemoryApprovals::default()),
        Arc::new(MemoryDevices::default()),
        ApprovalKey::of(&vault)?,
    );
    if said.trim().is_empty() {
        return Ok(());
    }
    let said: Value = serde_json::from_str(said)?;
    let place = home.join("state/ledger.sqlite");
    let ledger = Ledger::open(&place, Arc::new(SystemClock), Arc::new(RandomIds))?;
    ledger.write(|tx| word::write_in(&ledger, tx, &approvals, &said, false))?;
    Ok(())
}
