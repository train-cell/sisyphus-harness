"""Archive and restore with the real kernel: the bytes, the rights and the history come back as they
were (plan §10.7, H3, G3). A person approves the archive and undoes it."""

from __future__ import annotations

import stat
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.homeostasis import Homeostasis
from harness_protocol.client import KernelError
from tests.harness_evolve.homeostasis.kernel_support import (
    SKILL,
    TimeLine,
    a_kernel_on_a_clock,
    a_run_at_work,
    install,
    install_files,
    live_folder,
)
from tests.harness_memory.memory_support import Lab

ORGAN = "tokenizer-greek"


@dataclass
class Desk:
    """A plugin that runs code, in a home whose switches are all as they are at first: off."""

    lab: Lab
    time: TimeLine
    digest: str

    def __post_init__(self) -> None:
        self.homeostasis = Homeostasis(
            self.lab.system, self.lab.home, self.time, owner=self.lab.owner
        )
        self.live = self.lab.home / "store/artifacts" / ORGAN
        self.archive = self.lab.home / "store/archives" / ORGAN


@pytest.fixture
def desk() -> Iterator[Desk]:
    with a_kernel_on_a_clock() as (lab, clock):
        yield Desk(lab, TimeLine(clock), install(lab, "tokenizer_template", ORGAN))


def _tree(root: Path) -> dict[str, tuple[bytes | None, int]]:
    """Every file and folder under `root` with its bytes and its mode bits."""
    return {
        str(path.relative_to(root)): (
            None if path.is_dir() else path.read_bytes(),
            stat.S_IMODE(path.lstat().st_mode),
        )
        for path in sorted(root.rglob("*"))
    }


def test_an_archived_plugin_comes_back_byte_for_byte(desk: Desk) -> None:
    before = _tree(desk.live)
    # The kernel keeps a script executable; the exact bits are compared with the tree below.
    assert (live_folder(desk.lab, ORGAN) / "entry.mjs").stat().st_mode & 0o111
    ask = {"artifact_id": ORGAN, "sha256": desk.digest}
    manifest = desk.lab.system.call("store.get_manifest", {**ask})

    step = desk.homeostasis.approve_archive(ORGAN)
    assert (step.before, step.after, step.reason) == ("active", "archived", "owner")
    assert (desk.live.exists(), desk.archive.is_dir()) == (False, True)
    assert (desk.archive / "live" / "entry.mjs").stat().st_mode & 0o111
    # It stands in the list, so that somebody finds it again.
    [shown] = desk.homeostasis.accounts().accounts
    assert (shown["organ_id"], shown["state"], shown["reason"]) == (ORGAN, "archived", "archived")
    with pytest.raises(EvolveFailure, match="ERR_ARCHIVED"):
        desk.homeostasis.approve_archive(ORGAN)

    back = desk.homeostasis.restore(ORGAN)
    assert (back.before, back.after) == ("archived", "active")
    assert (_tree(desk.live), desk.archive.exists()) == (before, False)
    assert desk.lab.system.call("store.get_manifest", {**ask}) == manifest


def test_a_year_later_it_still_comes_back_as_it_was(desk: Desk) -> None:
    before = _tree(desk.live)
    desk.homeostasis.approve_archive(ORGAN)
    desk.time.days(400)
    # With the switches off, too: nothing that undoes something asks for one.
    desk.homeostasis.restore(ORGAN)
    assert _tree(desk.live) == before


def test_a_changed_archive_is_not_restored(desk: Desk) -> None:
    desk.homeostasis.approve_archive(ORGAN)
    (desk.archive / "live" / "entry.mjs").write_bytes(b"console.log('changed')\n")
    with pytest.raises(KernelError) as refused:
        desk.homeostasis.restore(ORGAN)
    assert refused.value.code == "ERR_ARTIFACT_CORRUPT"
    assert (desk.archive.is_dir(), desk.live.exists()) == (True, False)


def test_a_person_does_not_put_away_what_is_pinned_or_at_work(desk: Desk) -> None:
    put_away = desk.homeostasis.approve_archive
    with a_run_at_work(desk.lab, ORGAN), pytest.raises(EvolveFailure, match="ERR_IN_USE"):
        put_away(ORGAN)
    _in_the_account(desk)
    desk.lab.owner.call("ledger.pin_organ", {"organ_id": ORGAN, "pinned": True})
    with pytest.raises(EvolveFailure, match="ERR_PINNED"):
        put_away(ORGAN)
    with pytest.raises(EvolveFailure, match="ERR_NOT_FOUND"):
        put_away("tokenizer-gone")
    assert desk.live.is_dir()


def test_what_was_put_away_through_the_store_is_found_too(desk: Desk) -> None:
    before = _tree(desk.live)
    desk.lab.owner.call("store.archive_organ", {"artifact_id": ORGAN})
    [shown] = desk.homeostasis.accounts().accounts
    assert (shown["organ_id"], shown["kind"], shown["state"]) == (ORGAN, "tokenizer", "archived")
    desk.homeostasis.restore(ORGAN)
    assert _tree(desk.live) == before


def test_what_the_owner_has_turned_off_the_owner_turns_on(desk: Desk) -> None:
    before = _tree(desk.live)
    desk.lab.owner.call("store.disable_organ", {"artifact_id": ORGAN})
    [shown] = desk.homeostasis.accounts().accounts
    assert (shown["state"], shown["reason"]) == ("disabled", "disabled")
    with pytest.raises(EvolveFailure, match="ERR_ORGAN_DISABLED"):
        desk.homeostasis.approve_archive(ORGAN)
    step = desk.homeostasis.restore(ORGAN)
    assert (step.before, step.after, _tree(desk.live)) == ("disabled", "active", before)


@pytest.mark.parametrize(("off", "was"), [("disable", "disabled"), ("archive", "archived")])
def test_the_account_says_that_it_was_away_also_when_no_review_has_seen_it(
    desk: Desk, off: str, was: str
) -> None:
    """Who reads the account later can say that it came back, and since when (§14)."""
    desk.homeostasis.review()
    desk.lab.owner.call(f"store.{off}_organ", {"artifact_id": ORGAN})
    desk.homeostasis.restore(ORGAN)
    [account] = desk.lab.system.call("ledger.organ_accounts", {"limit": 200})["items"]
    assert (account["state"], account["state_before"]) == ("active", was)
    # A later look at the same plugin does not change that.
    desk.homeostasis.review()
    [account] = desk.lab.system.call("ledger.organ_accounts", {"limit": 200})["items"]
    assert (account["state"], account["state_before"]) == ("active", was)


def test_what_is_pinned_and_away_comes_back_too(desk: Desk) -> None:
    _in_the_account(desk)
    desk.lab.owner.call("store.archive_organ", {"artifact_id": ORGAN})
    desk.lab.owner.call("ledger.pin_organ", {"organ_id": ORGAN, "pinned": True})
    assert desk.homeostasis.restore(ORGAN).before == "archived"
    assert desk.live.is_dir()


def test_skills_are_not_here_and_a_learned_rule_comes_back(desk: Desk) -> None:
    """The archive of the store has parts of every kind. The skills have their curator (§9.3)."""
    rule = {"RULE.md": "Κράτα το μήνυμα μικρό.\n".encode()}
    install_files(desk.lab, "skill.greek", "skill", SKILL)
    install_files(desk.lab, "rule.commits", "prompt_module", rule)
    for part in ("skill.greek", "rule.commits"):
        desk.lab.owner.call("store.archive_organ", {"artifact_id": part})
    seen = {row["organ_id"]: row["state"] for row in desk.homeostasis.accounts().accounts}
    assert seen == {ORGAN: "active", "rule.commits": "archived"}
    with pytest.raises(EvolveFailure, match="ERR_NOT_FOUND"):
        desk.homeostasis.restore("skill.greek")
    away = desk.lab.system.call("store.list_organs", {"limit": 200})["items"]
    assert away == ["rule.commits", "skill.greek"]
    step = desk.homeostasis.restore("rule.commits")
    assert (step.before, step.after) == ("archived", "active")
    assert live_folder(desk.lab, "rule.commits").is_dir()
    # The kernel keeps accounts of plugins alone.
    assert desk.lab.system.call("ledger.organ_accounts", {"limit": 200})["items"] == []


def test_a_person_puts_away_what_the_store_cannot_read(desk: Desk) -> None:
    [manifest] = (desk.live / "manifests").iterdir()
    manifest.chmod(0o600)
    manifest.write_text("{")
    before = _tree(desk.live)
    assert desk.homeostasis.approve_archive(ORGAN).after == "archived"
    assert _tree(desk.archive) == before


def _in_the_account(desk: Desk) -> None:
    """The kernel pins what has an account."""
    desk.homeostasis.approve_archive(ORGAN)
    desk.homeostasis.restore(ORGAN)


def test_without_a_person_nobody_puts_away_or_brings_back(desk: Desk) -> None:
    alone = Homeostasis(desk.lab.system, desk.lab.home, desk.time)
    for act in (alone.approve_archive, alone.restore):
        with pytest.raises(EvolveFailure, match="ERR_APPROVAL_REQUIRED"):
            act(ORGAN)
    assert desk.live.is_dir()
