"""A small right change of a package in Rust, asked of the whole judge. Its wrong versions have to
be built before a test can say no to one."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

from tests.harness_eval.core.core_support import Checkout, shared_cache, text, wrong_in

# Every version of the code builds all packages. So here are only the changed one, one that uses it
# and the contracts, or this test would take half an hour.
AWAY = tuple(
    f"crates/harness-{name}/"
    for name in ("guards", "kernel", "ledger", "store", "tokenizer", "trust")
)
LIB = "crates/harness-edit/src/lib.rs"
CODE = "crates/harness-edit/src/named.rs"
PROOF = "crates/harness-edit/tests/named.rs"
# `large` gives a type that only its body names, and `of` can work while the program is built.
NAMED = """//! Numbers with names, in the order in which they came (plan §7.5).

/// Some of them, each with a name.
pub struct Named(Vec<(String, u32)>);

impl Named {
    /// Two of them cannot have one name, and nobody has none.
    pub fn new(all: &[(&str, u32)]) -> Result<Self, String> {
        for (place, (name, _)) in all.iter().enumerate() {
            if name.is_empty() {
                return Err(format!("number {place} has no name"));
            }
            if all[..place].iter().any(|(other, _)| other == name) {
                return Err(format!("{name} is there twice"));
            }
        }
        let own = all
            .iter()
            .map(|(name, number)| ((*name).to_owned(), *number));
        Ok(Self(own.collect()))
    }

    /// Those that are not smaller than `least`.
    pub fn large(&self, least: u32) -> impl Iterator<Item = (&str, u32)> {
        let all = self.0.iter().map(|(name, number)| (name.as_str(), *number));
        all.filter(move |(_, number)| *number >= least)
    }
}
"""
ASKS = """//! Numbers with names.

use harness_edit::Named;

#[test]
fn the_large_ones_come_in_their_order() {
    let all = Named::new(&[("b", 7), ("a", 3), ("c", 5)]).unwrap();
    let found: Vec<(&str, u32)> = all.large(5).collect();
    assert_eq!(found, [("b", 7), ("c", 5)]);
    assert_eq!(all.large(0).count(), 3);
}

#[test]
fn refuses_a_name_that_is_there_twice() {
    let said = Named::new(&[("a", 1), ("b", 2), ("a", 3)]).err();
    assert_eq!(said.as_deref(), Some("a is there twice"));
}

#[test]
fn refuses_a_number_without_a_name() {
    let said = Named::new(&[("a", 1), ("", 2)]).err();
    assert_eq!(said.as_deref(), Some("number 1 has no name"));
}
"""


def test_a_right_change_of_rust_passes(tmp_path: Path) -> None:
    checkout = Checkout(tmp_path / "installation", without=AWAY)
    # The list of the libraries follows the packages that are there.
    words = ["cargo", "metadata", "--offline", "--format-version=1"]
    env = os.environ | {"CARGO_HOME": str(shared_cache() / "cargo")}
    subprocess.run(words, cwd=checkout.root, env=env, check=True, capture_output=True)
    checkout.commit()
    before = checkout.file(LIB)
    after = before.data.decode().replace("mod patch;\n", "mod named;\nmod patch;\n")
    after = after.replace("pub use text::", "pub use named::Named;\npub use text::")
    new = {LIB: text(after), CODE: text(NAMED), PROOF: text(ASKS)}
    found = checkout.judge(tmp_path / "room", {LIB: before}, new, limit_s=7200)
    assert wrong_in(found) == {}
    assert (found.negative_total, found.negative_refused) == (2, 2)
    assert "lint_rust" in {check["id"] for check in found.checks}
