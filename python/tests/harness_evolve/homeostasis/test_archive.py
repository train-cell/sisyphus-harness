"""Archive and restore with the real kernel: the bytes, the rights and the history come back as they
were (plan §10.7, H3, G3). A person approves the archive and undoes it."""

from __future__ import annotations

import stat
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.homeostasis import HOMEOSTASIS, Homeostasis
from harness_protocol.client import KernelError
from tests.harness_evolve.homeostasis.kernel_support import (
    TimeLine,
    a_kernel_on_a_clock,
    install,
    live_folder,
)
from tests.harness_evolve.observe.evolve_support import Work
from tests.harness_memory.memory_support import Lab

ORGAN = "tokenizer-greek"


@pytest.fixture
def desk() -> Iterator[tuple[Lab, TimeLine]]:
    with a_kernel_on_a_clock() as (lab, clock):
        Work(lab).switch(HOMEOSTASIS, True)
        yield lab, TimeLine(clock)


def _homeostasis(lab: Lab, time: TimeLine) -> Homeostasis:
    return Homeostasis(lab.system, lab.home, time, owner=lab.owner)


def _kill_switch(lab: Lab, evolution: bool) -> None:
    lab.owner.call(
        "guards.set_killswitch", {"evolution_enabled": evolution, "growth_enabled": False}
    )


def _tree(root: Path) -> dict[str, tuple[str, bytes | None, int]]:
    """Every file and folder under `root` with its bytes and its mode bits."""
    found: dict[str, tuple[str, bytes | None, int]] = {}
    for path in sorted(root.rglob("*")):
        mode = stat.S_IMODE(path.lstat().st_mode)
        name = str(path.relative_to(root))
        if path.is_dir():
            found[name] = ("dir", None, mode)
        else:
            found[name] = ("file", path.read_bytes(), mode)
    return found


def _store(lab: Lab, organ_id: str) -> Path:
    return lab.home / "store" / "artifacts" / organ_id


def _archive(lab: Lab) -> Path:
    return lab.home / "store" / "archives" / ORGAN


def test_an_archived_template_comes_back_byte_for_byte(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    _kill_switch(lab, True)
    digest = install(lab, "tokenizer_template", ORGAN)
    before = _tree(_store(lab, ORGAN))
    entry = live_folder(lab, ORGAN) / "entry.mjs"
    # The kernel keeps a script executable; the exact bits are compared with the tree below.
    assert entry.stat().st_mode & 0o111
    manifest = lab.system.call("store.get_manifest", {"artifact_id": ORGAN, "sha256": digest})

    step = _homeostasis(lab, time).approve_archive(ORGAN)
    assert (step.before, step.after) == ("active", "archived")
    assert not _store(lab, ORGAN).exists()
    assert _archive(lab).is_dir()
    assert (_archive(lab) / "live" / "entry.mjs").stat().st_mode & 0o111

    back = _homeostasis(lab, time).restore(ORGAN)
    assert back.after == "active"
    assert _tree(_store(lab, ORGAN)) == before
    assert (
        lab.system.call("store.get_manifest", {"artifact_id": ORGAN, "sha256": digest}) == manifest
    )
    assert not _archive(lab).exists()


def test_a_year_later_the_plugin_still_comes_back_as_it_was(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    _kill_switch(lab, True)
    install(lab, "tokenizer_template", ORGAN)
    before = _tree(_store(lab, ORGAN))
    _homeostasis(lab, time).approve_archive(ORGAN)
    time.days(400)
    _homeostasis(lab, time).restore(ORGAN)
    assert _tree(_store(lab, ORGAN)) == before


def test_the_kill_switch_stops_an_archive_but_not_an_undo(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    _kill_switch(lab, True)
    install(lab, "tokenizer_template", ORGAN)
    before = _tree(_store(lab, ORGAN))
    _homeostasis(lab, time).approve_archive(ORGAN)
    _kill_switch(lab, False)
    _homeostasis(lab, time).restore(ORGAN)
    assert _tree(_store(lab, ORGAN)) == before


def test_with_the_kill_switch_off_an_archive_is_refused(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    _kill_switch(lab, False)
    install(lab, "tokenizer_template", ORGAN)
    with pytest.raises(EvolveFailure, match="ERR_KILL_SWITCH"):
        _homeostasis(lab, time).approve_archive(ORGAN)
    assert _store(lab, ORGAN).is_dir()
    assert not _archive(lab).exists()


def test_a_tampered_archive_is_not_restored(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    _kill_switch(lab, True)
    install(lab, "tokenizer_template", ORGAN)
    _homeostasis(lab, time).approve_archive(ORGAN)
    (_archive(lab) / "live" / "entry.mjs").write_bytes(b"console.log('changed')\n")
    with pytest.raises(KernelError) as refused:
        _homeostasis(lab, time).restore(ORGAN)
    assert refused.value.code == "ERR_ARTIFACT_CORRUPT"
    assert _archive(lab).is_dir()
    assert not _store(lab, ORGAN).exists()


def test_a_pinned_plugin_is_refused_by_a_person_too(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    _kill_switch(lab, True)
    install(lab, "tokenizer_template", ORGAN)
    _homeostasis(lab, time).review()
    lab.owner.call("ledger.pin_organ", {"organ_id": ORGAN, "pinned": True})
    with pytest.raises(EvolveFailure, match="ERR_PINNED"):
        _homeostasis(lab, time).approve_archive(ORGAN)
    assert _store(lab, ORGAN).is_dir()


def test_a_plugin_in_a_running_session_is_refused(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    _kill_switch(lab, True)
    install(lab, "tokenizer_template", ORGAN)
    lab.session(surface="tui", says="")
    with pytest.raises(EvolveFailure, match="ERR_IN_USE"):
        _homeostasis(lab, time).approve_archive(ORGAN)
    assert _store(lab, ORGAN).is_dir()
