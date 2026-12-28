"""The program changes its own code only in a checkout of it, and says so before the kernel is asked
(M8.1-R38). An installed program has no `.git` beside its code."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.__main__ import NO_CHECKOUT, OWN_CODE, checkout_missing
from harness_evolve.suites import ROOT


def test_a_folder_without_git_is_no_checkout(tmp_path: Path) -> None:
    assert checkout_missing(tmp_path)


def test_a_checkout_and_a_worktree_of_it_have_git(tmp_path: Path) -> None:
    (tmp_path / ".git").mkdir()
    assert not checkout_missing(tmp_path)
    worktree = tmp_path / "worktree"
    worktree.mkdir()
    (worktree / ".git").write_text("gitdir: /somewhere/else\n", encoding="utf-8")
    assert not checkout_missing(worktree)


def test_the_folder_of_the_tests_is_a_checkout() -> None:
    assert not checkout_missing(ROOT)


def test_the_commands_that_change_the_code_are_named_with_their_reason() -> None:
    assert OWN_CODE == ("core", "bundle")
    assert "git checkout" in NO_CHECKOUT and "docs/guides/INSTALL.md" in NO_CHECKOUT
