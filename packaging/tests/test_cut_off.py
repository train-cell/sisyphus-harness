"""A real SIGKILL before each step of an upgrade, a rollback, an install and an uninstall, and then
what a person does: look, work on, run it again (plan section 16.6, card M8.1, review points 9, 13).

`cut_off.py` finds the steps by running the real command, so a new step is killed too."""

from __future__ import annotations

import shutil
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from conftest_archive import build_archive
from contents import ROOT, program_schema
from installed import INSTALLER, LIFECYCLE, Archive, Life, newest, old_ledger, steps_of
from place import strangers

NOW = program_schema(ROOT)
# Every kill has a computer of its own, so a few people can have one at the same time.
AT_ONCE = 4


@pytest.fixture(scope="module")
def releases(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Archive]:
    base = tmp_path_factory.mktemp("releases")
    return {
        "0.1.0": build_archive(base / "old", "0.1.0", small=True, schema=NOW - 1),
        "0.1.1": build_archive(base / "new", "0.1.1", small=True),
    }


@pytest.fixture(scope="module")
def before(tmp_path_factory: pytest.TempPathFactory, releases: dict[str, Archive]) -> Life:
    """0.1.0 with one session. Each kill gets its own copy of this computer."""
    life = Life.begin(tmp_path_factory.mktemp("before"))
    assert life.install(releases["0.1.0"]).code == 0
    old_ledger(life, NOW - 1, "before")
    return life


def upgrade_words(life: Life, archive: Archive) -> tuple[object, ...]:
    return ("upgrade", "--place", life.place, "--archive", archive[0], "--sums", archive[1])


def whole(life: Life, step: str) -> None:
    """What is true after every kill: one version runs, and it reads the ledger of the person."""
    version = life.version()
    assert version in ("0.1.0", "0.1.1"), step
    folder = life.place / "versions" / str(version)
    for name in ("bin/harness-kernel", "release.json", ".venv/bin/python"):
        assert (folder / name).exists(), (step, name)
    assert "before" in life.sessions(), step
    assert newest(life.ledger) <= (NOW if version == "0.1.1" else NOW - 1), step


def nothing_left(life: Life, step: str, versions: set[str], copies: int) -> None:
    """What is true when all is done: no journal, no half folder, no copy that nobody named."""
    assert strangers(life.place) == [], step
    assert {path.name for path in (life.place / "versions").iterdir()} == versions, step
    state = {path.name for path in (life.place / "state").iterdir()}
    assert state == {"receipt.json", "place.lock"}, step
    data = {path.name for path in life.ledger.parent.iterdir()}
    # This test has looked into the ledger, and SQLite leaves its two files when it only reads.
    of_sqlite = {"ledger.sqlite-wal", "ledger.sqlite-shm"}
    known = {"ledger.sqlite", "created", "approvals.mark", "backups"} | of_sqlite
    assert {name for name in data - known if not name.startswith("ledger-")} == set(), step
    assert len(life.copies()) == copies, (step, life.copies())
    # A copy of the archive can stay in the folder for temporary files. A ledger never does.
    outside = [path for path in life.temporary.rglob("*") if "ledger" in path.name]
    assert outside == [], step


def throw_away(life: Life) -> None:
    shutil.rmtree(life.app_home.parent)
    shutil.rmtree(life.person.parent)


def at_each(steps: list[str], killed: Callable[[int, str], None]) -> None:
    """One after the other they take three times as long. The first one that is wrong ends it."""
    pool = ThreadPoolExecutor(AT_ONCE)
    try:
        assert len(list(pool.map(killed, range(len(steps)), steps))) == len(steps)
    finally:
        pool.shutdown(cancel_futures=True)


def test_a_kill_before_each_step_of_an_upgrade(before: Life, releases: dict[str, Archive]) -> None:
    archive = releases["0.1.1"]
    listed = before.copy()
    steps = steps_of(listed, LIFECYCLE, *upgrade_words(listed, archive))
    assert any("copyfile" in step for step in steps) and len(steps) > 30
    throw_away(listed)

    def killed(number: int, step: str) -> None:
        life = before.copy()
        said = life.run(LIFECYCLE, *upgrade_words(life, archive), cut=("kill", number))
        assert said.code == -9, (step, said)
        whole(life, step)
        is_unfinished = (life.place / "state" / "journal.json").exists()
        done = {"before"}
        if life.version() == "0.1.0":
            # The person sees that nothing happened, and works on.
            life.works("meanwhile")
            done = {"before", "meanwhile"}
        # Every second person goes on, the others want back what they had.
        if number % 2 == 0 or not is_unfinished:
            words = ("--resume",) if is_unfinished else ()
            again = life.upgrade(archive, *words)
            is_done = life.version() == "0.1.1" and "ERR_ALREADY" in again.err
            assert again.code == 0 or is_done, (step, again)
            assert life.version() == "0.1.1" and newest(life.ledger) == NOW, step
            nothing_left(life, step, {"0.1.0", "0.1.1"}, copies=1)
            assert life.sessions(life.copies("backup")[0]) == done, step
        else:
            had_switched = life.version() == "0.1.1"
            again = life.rollback("--yes")
            assert again.code == 0, (step, again)
            assert life.version() == "0.1.0" and newest(life.ledger) == NOW - 1, step
            # The backup, and the ledger that the new version had, when there was one.
            nothing_left(life, step, {"0.1.0"}, copies=2 if had_switched else 0)
        assert life.sessions() == done, step
        throw_away(life)

    at_each(steps, killed)


def test_a_kill_before_each_step_of_a_rollback(before: Life, releases: dict[str, Archive]) -> None:
    after = before.copy()
    assert after.upgrade(releases["0.1.1"]).code == 0
    after.works("after")
    listed = after.copy()
    steps = steps_of(listed, LIFECYCLE, "rollback", "--place", listed.place, "--yes")
    assert len(steps) > 15
    throw_away(listed)

    def killed(number: int, step: str) -> None:
        life = after.copy()
        said = life.rollback("--yes", cut=("kill", number))
        assert said.code == -9, (step, said)
        whole(life, step)
        everything = life.sessions().union(*(life.sessions(p) for p in life.copies("before")))
        assert "after" in everything, f"{step}: what was done since the upgrade is nowhere"
        has_gone_back = life.version() == "0.1.0"
        if has_gone_back:
            life.works("meanwhile")
        again = life.rollback("--yes")
        assert again.code == 0 or "ERR_ROLLED_BACK" in again.err, (step, again)
        assert life.version() == "0.1.0", step
        assert life.sessions() == ({"before", "meanwhile"} if has_gone_back else {"before"}), step
        kept = life.copies("before-rollback")
        assert any("after" in life.sessions(path) for path in kept), step
        nothing_left(life, step, {"0.1.0"}, copies=1 + len(kept))
        throw_away(life)

    at_each(steps, killed)


def test_a_kill_before_each_step_of_an_install(
    tmp_path: Path, releases: dict[str, Archive]
) -> None:
    archive = releases["0.1.0"]
    listed = Life.begin(tmp_path / "listed")
    words = ("install", "--archive", archive[0], "--sums", archive[1], "--place")
    steps = steps_of(listed, INSTALLER, *words, listed.place)
    assert len(steps) > 10

    def killed(number: int, step: str) -> None:
        life = Life.begin(tmp_path / str(number))
        assert life.run(INSTALLER, *words, life.place, cut=("kill", number)).code == -9, step
        again = life.install(archive)
        assert again.code == 0 or "ERR_ALREADY" in again.err, (step, again)
        assert life.version() == "0.1.0", step
        assert strangers(life.place) == [], step
        assert [path.name for path in (life.place / "versions").iterdir()] == ["0.1.0"], step
        life.open_home()
        throw_away(life)

    at_each(steps, killed)


def test_a_kill_before_each_step_of_an_uninstall_with_the_data(
    tmp_path: Path, before: Life
) -> None:
    def words(life: Life) -> tuple[object, ...]:
        tail = ("--app-home", life.app_home, "--remove-data", "--yes")
        return ("uninstall", "--place", life.place, *tail)

    def with_a_photo() -> Life:
        life = before.copy()
        (life.app_home / "my photo.jpg").write_text("mine\n", encoding="utf-8")
        return life

    listed = with_a_photo()
    steps = steps_of(listed, INSTALLER, *words(listed))
    assert len(steps) > 8 and not listed.ledger.exists()
    throw_away(listed)

    def killed(number: int, step: str) -> None:
        life = with_a_photo()
        assert life.run(INSTALLER, *words(life), cut=("kill", number)).code == -9, step
        assert (life.app_home / "my photo.jpg").is_file(), step
        if (life.app_home / "state" / "created").exists():
            again = life.run(INSTALLER, *words(life))
        else:
            again = life.uninstall()
        assert again.code == 0 or "ERR_NOT_INSTALLED" in again.err, (step, again)
        # After the last file of all only empty folders can be left, and nobody knows whose.
        assert [path for path in life.place.rglob("*") if not path.is_dir()] == [], step
        assert not life.ledger.exists(), step
        assert (life.app_home / "my photo.jpg").is_file(), step
        throw_away(life)

    at_each(steps, killed)
