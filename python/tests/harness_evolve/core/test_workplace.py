"""The folder in which an author writes a change of the program (plan §10.8 step 2), and what of it
can become a change. The checkout is this one."""

from __future__ import annotations

import json
import os
import tempfile
import unicodedata
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_eval.core.objects import FILE, PROGRAM, Git
from harness_eval.core.room import File, Stand, tools_of
from harness_evolve.core.workplace import (
    MOST_BYTES,
    Workplace,
    as_refusal,
    as_text,
    changes_in,
    close_others,
    from_text,
)
from harness_evolve.errors import EvolveFailure
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

RESERVE = "packages/context/src/slots/reserve.ts"
SCRIPT = "scripts/check.sh"


@pytest.fixture
def place(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Workplace:
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(kernel_binary()))
    return Workplace(tmp_path, "writes-1", REPO_ROOT)


def kept(home: Path) -> list[Path]:
    return sorted((home / "evolve/core").glob("*.json"))


def test_the_author_sees_the_program_and_nothing_that_the_change_is_measured_with(
    place: Workplace, tmp_path: Path
) -> None:
    stand = place.open("HEAD")
    tree = stand.tree
    try:
        base = Git(REPO_ROOT).entries(Git(REPO_ROOT).commit())
        assert (tree / RESERVE).is_file()
        assert (tree / "evals/contracts").is_dir()
        for name in ("dev", "frozen", "generator", "experiments"):
            assert any(path.startswith(f"evals/{name}/") for path in base)
            assert not (tree / "evals" / name).exists()
        # One commit of nobody, and no word of the real history.
        git = Git(tree)
        assert git.line("rev-list", "--count", "HEAD") == "1"
        assert git.line("log", "-1", "--format=%an <%ae>") == "base <base@example.com>"
        assert changes_in(stand) == {}
        assert json.loads(kept(tmp_path)[0].read_text()) == str(tree.parents[1])
    finally:
        place.close()
    assert not tree.parents[1].exists()
    assert kept(tmp_path) == []


def test_what_a_stop_has_left_is_not_used_again(place: Workplace, tmp_path: Path) -> None:
    first = place.open("HEAD").tree
    (first / RESERVE).write_text("export {};\n")
    # The same trial goes on after the stop.
    stand = place.open("HEAD")
    try:
        assert not first.parents[1].exists()
        assert changes_in(stand) == {}
        # A trial that has not ended keeps its folder, and one that has ended does not.
        close_others(tmp_path, {"writes-1"})
        assert stand.tree.is_dir()
        close_others(tmp_path, {"writes-2"})
        assert not stand.tree.parents[1].exists()
        assert kept(tmp_path) == []
    finally:
        place.close()


STARTS_ONE = """
from tests.harness_protocol.client_support import kill_kernel, make_home, start_kernel

kernel = start_kernel(make_home())
print("it answers")
kill_kernel(kernel)
"""


def test_a_new_test_can_start_a_kernel_behind_the_wall(place: Workplace) -> None:
    """The address of a kernel is the path of a file, and the system takes only 103 bytes for it. In
    the usual folder for temporary files the wall alone had used them up, and every new test with a
    kernel was refused as one that does not pass."""
    stand = place.open("HEAD")
    try:
        said = stand.run(
            [str(tools_of(REPO_ROOT, kernel_binary().parent).python), "-c", STARTS_ONE], 120
        )
        assert said.code == 0, said.text[-2000:]
        assert said.text == "it answers\n"
    finally:
        place.close()


def test_never_takes_a_folder_away_that_is_not_one_of_ours(tmp_path: Path) -> None:
    folder = tmp_path / "evolve/core"
    folder.mkdir(parents=True)
    mine = tmp_path / "hc-δικό-μου"
    beside = Path(tempfile.mkdtemp(prefix="not-hc-", dir="/tmp"))
    try:
        for number, root in enumerate((mine, beside)):
            root.mkdir(exist_ok=True)
            (root / "a.txt").write_text("ένα")
            (folder / f"writes-{number}.json").write_text(json.dumps(str(root)))
        close_others(tmp_path, ())
        assert kept(tmp_path) == []
        assert [(root / "a.txt").read_text() for root in (mine, beside)] == ["ένα", "ένα"]
    finally:
        (beside / "a.txt").unlink(missing_ok=True)
        beside.rmdir()


def test_the_disk_says_what_the_author_has_done(place: Workplace) -> None:
    stand = place.open("HEAD")
    try:
        tree = stand.tree
        (tree / RESERVE).write_text("export {};\n")
        (tree / "packages/context/src/slots/μερίδιο.ts").write_text("export {};\n// νέο\n")
        (tree / "packages/context/src/state.ts").unlink()
        (tree / SCRIPT).write_text("#!/bin/bash\n")
        # What git would leave out counts too, and what Python remembers does not.
        (tree / "packages/context/src/slots/.env").write_text("x\n")
        remembered = tree / "python/harness_memory/__pycache__"
        remembered.mkdir()
        (remembered / "a.cpython-312.pyc").write_bytes(b"\0")
        found = changes_in(stand)
    finally:
        place.close()
    assert found == {
        RESERVE: File(b"export {};\n", FILE),
        "packages/context/src/slots/μερίδιο.ts": File("export {};\n// νέο\n".encode(), FILE),
        "packages/context/src/state.ts": None,
        SCRIPT: File(b"#!/bin/bash\n", PROGRAM),
        "packages/context/src/slots/.env": File(b"x\n", FILE),
    }
    # After a stop the same change comes out of what was kept.
    assert from_text(as_text(found)) == found


def linked(stand: Stand) -> None:
    (stand.tree / "packages/context/src/a.ts").symlink_to("/etc/hosts")


def piped(stand: Stand) -> None:
    os.mkfifo(stand.tree / "packages/context/src/a.ts")


def twice(stand: Stand) -> None:
    os.link(stand.tree / RESERVE, stand.tree / "packages/context/src/a.ts")


def in_two_parts(stand: Stand) -> None:
    name = unicodedata.normalize("NFD", "μερίδιο.ts")
    (stand.tree / "packages/context/src" / name).write_text("export {};\n")


def started(stand: Stand) -> None:
    (stand.tree / RESERVE).chmod(0o755)


def changed_and_started(stand: Stand) -> None:
    (stand.tree / RESERVE).write_text("export {};\n")
    (stand.tree / RESERVE).chmod(0o755)


def new_program(stand: Stand) -> None:
    place = stand.tree / "packages/context/src/a.ts"
    place.write_text("#!/bin/sh\n")
    place.chmod(0o755)


def too_large(stand: Stand) -> None:
    (stand.tree / "packages/context/src/a.ts").write_text("x" * (MOST_BYTES + 1))


def own_repository(stand: Stand) -> None:
    (stand.tree / "packages/context/.git").mkdir()


@pytest.mark.parametrize(
    ("does", "why"),
    [
        (linked, "is a link, a second name of another file, or no file at all"),
        (piped, "is a link, a second name of another file, or no file at all"),
        (twice, "is a link, a second name of another file, or no file at all"),
        (in_two_parts, "has letters in two parts"),
        (started, "may be started now"),
        (changed_and_started, "may be started now"),
        (new_program, "is a new program"),
        (too_large, "has more than 512 KiB"),
        (own_repository, "is a link, a second name of another file, or no file at all"),
    ],
)
def test_refuses_what_is_no_plain_file(
    place: Workplace, does: Callable[[Stand], None], why: str
) -> None:
    stand = place.open("HEAD")
    try:
        does(stand)
        with pytest.raises(EvolveFailure) as refused:
            changes_in(stand)
    finally:
        place.close()
    assert refused.value.code == "ERR_PATCH_UNFIT"
    assert why in refused.value.message
    # The refusal is kept like an answer, so a second look after a stop says the same.
    with pytest.raises(EvolveFailure) as again:
        from_text(as_refusal(refused.value))
    assert (again.value.code, again.value.message) == (refused.value.code, refused.value.message)
