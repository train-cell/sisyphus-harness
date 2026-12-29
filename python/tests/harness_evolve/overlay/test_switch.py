"""Another commit in the place of the one on which the checkout stands, in one move (plan §16.2,
"switch in one step"; §10.8)."""

from __future__ import annotations

import os
import shutil
import threading
from pathlib import Path

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.overlay import moves
from harness_evolve.overlay.journal import JOURNAL
from harness_evolve.overlay.names import BASE, BRANCH, TIP
from harness_evolve.overlay.paths import FOLDER, is_safe
from harness_evolve.overlay.standing import look
from harness_evolve.overlay.switch import FINISHED, TAKEN_BACK, Disturbed, Switch
from tests.harness_evolve.overlay.overlay_support import (
    Repo,
    What,
    killed_at,
    link,
    program,
    to_overlay,
)

OLD: dict[str, What] = {
    "a.txt": "άλφα\n",
    "gone/deep/b.txt": "βήτα\n",
    "έγγραφα/γ.txt": "γάμμα\n",
    "run.sh": "echo 1\n",
    "way": link("a.txt"),
    "stays.txt": "μένει\n",
    "Readme.md": "# τίτλος\n",
    "becomes": "ένα αρχείο\n",
    "raw.bin": bytes(range(256)),
    "real/d/x.txt": "ξ\n",
    "was-link": link("real"),
    "was-folder/x.txt": "χ\n",
    "was-folder/d/x.txt": "ψ\n",
}
# Text, a deletion, a new folder, a mode, a link, a name in other letters, a file for a folder, a
# folder for a link to one, and a link for a folder.
CHANGES: dict[str, What] = {
    "a.txt": "άλφα, δεύτερη έκδοση\n",
    "gone/deep/b.txt": None,
    "έγγραφα/γ.txt": "γάμμα 2\n",
    "run.sh": program("echo 1\n"),
    "way": link("stays.txt"),
    "Readme.md": None,
    "README.md": "# τίτλος\n",
    "becomes": None,
    "becomes/a/folder.txt": "τώρα φάκελος\n",
    "raw.bin": bytes(reversed(range(256))),
    "new/ένα.txt": "νέο\n",
    "was-link": None,
    "was-link/d/x.txt": "ξ 2\n",
    "was-folder/x.txt": None,
    "was-folder/d/x.txt": None,
    "was-folder": link("real"),
}


@pytest.fixture(scope="module")
def first(tmp_path_factory: pytest.TempPathFactory) -> tuple[Repo, str, str]:
    repo = Repo.made(tmp_path_factory.mktemp("switch") / "repo", OLD)
    return repo, repo.git.commit(), repo.beside(CHANGES)


@pytest.fixture
def at(first: tuple[Repo, str, str], tmp_path: Path) -> tuple[Repo, Path, str, str]:
    repo, old, new = first
    return copied(repo, tmp_path / "own"), folder(tmp_path / "state"), old, new


def copied(repo: Repo, to: Path) -> Repo:
    shutil.copytree(repo.root, to, symlinks=True)
    return Repo(to.resolve())


def folder(place: Path) -> Path:
    place.mkdir()
    return place


def tree(repo: Repo, commit: str) -> dict[str, tuple[str, bytes]]:
    """The files of a commit, written by git itself."""
    own = repo.root.with_name(f"{repo.root.name}-{commit[:8]}")
    if not own.exists():
        repo.git.ask("worktree", "add", "-q", "--detach", str(own), commit)
    found = Repo(own).on_disk()
    found.pop(".git", None)
    return found


def test_every_kind_of_change_arrives_and_the_checkout_is_clean(
    at: tuple[Repo, Path, str, str],
) -> None:
    repo, state, old, new = at
    repo.put({"notes.txt": "ένα αρχείο του χρήστη, που το git δεν ξέρει\n"})
    Switch(repo.root, state).go(to_overlay(old, new))
    (repo.root / "notes.txt").unlink()
    repo.is_whole(new, BRANCH, state)
    assert repo.on_disk() == tree(repo, new)
    assert not (repo.root / "gone").exists(), "a folder without a file goes too"
    assert "README.md" in [one.name for one in repo.root.iterdir()]
    assert (repo.git.commit(TIP), repo.git.commit(BASE)) == (new, old)
    assert repo.git.commit("main") == old, "the branch of before stays where it was"


@pytest.mark.parametrize("how", ["before", "back"])
def test_a_kill_at_any_step_leaves_the_old_or_the_new_and_the_next_command_ends_it(
    first: tuple[Repo, str, str], tmp_path: Path, how: str
) -> None:
    repo, old, new = first
    ends, step = [], 0
    while True:
        step += 1
        own = copied(repo, tmp_path / f"own-{step}")
        state = folder(tmp_path / f"state-{step}")
        # A file in the way of the last one: everything that has changed goes back.
        writes = "new" if how == "back" else None
        was_killed = killed_at(step, own, state, to_overlay(old, new), writes=writes)
        ended = Switch(own.root, state).recover()
        if not was_killed:
            assert ended is None
            break
        ends.append(ended and ended.how)
        if how == "back":
            (own.root / "new").unlink()
        after = own.git.commit()
        assert after in (old, new)
        own.is_whole(after, BRANCH if after == new else "main", state)
        assert own.on_disk() == tree(repo, after)
        shutil.rmtree(own.root)
    # The journal is there from the first step on, so a stop is always finished or taken back.
    assert step > 12
    assert set(ends) == ({FINISHED} if how == "before" else {TAKEN_BACK})


def test_a_kill_while_a_stop_is_ended_changes_nothing_of_that(
    first: tuple[Repo, str, str], tmp_path: Path
) -> None:
    repo, old, new = first
    for step in range(1, 100):
        own, state = copied(repo, tmp_path / f"own-{step}"), folder(tmp_path / f"state-{step}")
        assert killed_at(6, own, state, to_overlay(old, new))
        was_killed = killed_at(step, own, state, None)
        Switch(own.root, state).recover()
        own.is_whole(new, BRANCH, state)
        assert own.on_disk() == tree(repo, new)
        shutil.rmtree(own.root)
        if not was_killed:
            assert step > 5
            return
    raise AssertionError("it never came to its end")


@pytest.mark.parametrize("step", ["journal", "laid out", "file a.txt", "index"])
def test_what_a_person_saves_in_the_middle_stays_and_everything_else_goes_back(
    at: tuple[Repo, Path, str, str], step: str
) -> None:
    repo, state, old, new = at

    def tells(now: str) -> None:
        if now == step:
            repo.put({"a.txt": "γραμμένο τώρα από τον χρήστη\n"})

    with pytest.raises(Disturbed) as said:
        Switch(repo.root, state, tells).go(to_overlay(old, new))
    assert said.value.kept == ("a.txt",)
    assert "a.txt" in said.value.message
    assert (repo.root / "a.txt").read_text(encoding="utf-8") == "γραμμένο τώρα από τον χρήστη\n"
    seen = look(repo.root)
    assert (seen.branch, seen.commit, seen.changed) == ("main", old, ("a.txt",))
    repo.git.ask("checkout", "--", "a.txt")
    repo.is_whole(old, "main", state)
    assert repo.on_disk() == tree(repo, old)


def test_an_editor_that_saves_without_a_pause_loses_no_word(
    at: tuple[Repo, Path, str, str],
) -> None:
    """The file is exchanged and given back in the same moments in which somebody writes it."""
    repo, state, old, new = at
    place, stop = repo.root / "έγγραφα/γ.txt", threading.Event()
    last = ""

    def saves() -> None:
        nonlocal last
        number = 0
        while not stop.is_set():
            number += 1
            part = place.with_name(".γ.txt.swp")
            part.write_text(text := f"εκδοχή {number}\n", encoding="utf-8")
            part.replace(place)
            last = text

    def tells(now: str) -> None:
        if now == "laid out":
            editor.start()

    editor = threading.Thread(target=saves)
    try:
        with pytest.raises(Disturbed):
            Switch(repo.root, state, tells).go(to_overlay(old, new))
    finally:
        stop.set()
        editor.join()
    assert place.read_text(encoding="utf-8") == last
    assert look(repo.root).changed == ("έγγραφα/γ.txt",)


def test_a_file_that_is_in_the_way_is_named_before_anything_begins(
    at: tuple[Repo, Path, str, str],
) -> None:
    repo, state, old, new = at
    repo.put({"new/ένα.txt": "του χρήστη\n", "a.txt": "του χρήστη\n"})
    before = repo.on_disk()
    with pytest.raises(Disturbed) as said:
        Switch(repo.root, state).go(to_overlay(old, new))
    assert said.value.kept == ("a.txt", "new/ένα.txt")
    assert repo.on_disk() == before
    assert not (state / JOURNAL).exists()


def test_what_is_chosen_for_the_next_commit_is_not_lost(at: tuple[Repo, Path, str, str]) -> None:
    repo, state, old, new = at
    index = repo.root / ".git/index"

    def tells(now: str) -> None:
        if now == "file a.txt":
            repo.git.ask("rm", "-q", "--cached", "stays.txt")

    with pytest.raises(EvolveFailure, match="ERR_HUMAN_DRIFT") as said:
        Switch(repo.root, state, tells).go(to_overlay(old, new))
    assert "chosen other files" in said.value.message
    assert repo.on_disk() == tree(repo, old)
    assert "D  stays.txt" in repo.git.line("status", "--porcelain")
    repo.git.ask("reset", "-q")

    # Its own index comes back byte for byte when the switch is stopped later than that.
    was = index.read_bytes()

    def late(now: str) -> None:
        if now == "index":
            repo.put({"raw.bin": b"1"})

    with pytest.raises(Disturbed):
        Switch(repo.root, state, late).go(to_overlay(old, new))
    assert index.read_bytes() == was


def test_a_branch_that_moves_meanwhile_is_not_written_over(
    at: tuple[Repo, Path, str, str],
) -> None:
    repo, state, old, new = at

    def tells(now: str) -> None:
        if now == "index":
            repo.git.ask("update-ref", TIP, old)

    with pytest.raises(EvolveFailure, match="nothing has changed"):
        Switch(repo.root, state, tells).go(to_overlay(old, new))
    assert repo.git.commit(TIP) == old
    assert repo.git.line("for-each-ref", BASE) == "", "both names or none"
    repo.is_whole(old, "main", state)


def test_a_full_disk_is_seen_before_the_first_file_changes(
    at: tuple[Repo, Path, str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, state, old, new = at
    writes = os.fsync
    count = 0

    def full(number: int) -> None:
        nonlocal count
        count += 1
        if count == 7:
            raise OSError(28, "No space left on device")
        writes(number)

    # stands in: a disk that is full after some files. Nobody can fill the real one in a test.
    monkeypatch.setattr(os, "fsync", full)
    with pytest.raises(EvolveFailure, match="No space left") as said:
        Switch(repo.root, state).go(to_overlay(old, new))
    assert said.value.code == "ERR_OVERLAY_FILE"
    repo.is_whole(old, "main", state)
    assert repo.on_disk() == tree(repo, old)


def test_a_disk_that_cannot_exchange_two_names_does_it_in_three_steps(
    at: tuple[Repo, Path, str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, state, old, new = at

    def cannot(*_: object) -> bool:
        return False

    # stands in: a disk that cannot exchange two names in one step, such as one of the network
    monkeypatch.setattr(moves, "_renamed", cannot)
    Switch(repo.root, state).go(to_overlay(old, new))
    repo.is_whole(new, BRANCH, state)
    assert repo.on_disk() == tree(repo, new)


def test_a_stop_between_those_three_steps_is_ended_too(
    at: tuple[Repo, Path, str, str],
) -> None:
    repo, state, old, new = at
    seen = []

    def tells(now: str) -> None:
        if now == "laid out":
            # The first of the three steps for `a.txt`, and then the program is gone.
            [spare] = [
                one
                for one in (repo.root / FOLDER).iterdir()
                if one.is_file() and one.read_bytes() == "άλφα, δεύτερη έκδοση\n".encode()
            ]
            seen.append(spare)
            (repo.root / "a.txt").rename(spare.with_name(spare.name + "-aside"))
            raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        Switch(repo.root, state, tells).go(to_overlay(old, new))
    assert seen
    ended = Switch(repo.root, state).recover()
    assert ended is not None
    assert ended.how == FINISHED
    repo.is_whole(new, BRANCH, state)
    assert repo.on_disk() == tree(repo, new)


@pytest.mark.parametrize("damage", ["{", "[]", '{"format": 1}', '{"format": 2, "checkout": "x"}'])
def test_a_journal_that_nobody_can_read_is_said_and_nothing_is_touched(
    at: tuple[Repo, Path, str, str], damage: str
) -> None:
    repo, state, _, _ = at
    (state / JOURNAL).write_text(damage, encoding="utf-8")
    before = repo.on_disk()
    with pytest.raises(EvolveFailure, match="ERR_RECONCILE_JOURNAL"):
        Switch(repo.root, state).recover()
    assert repo.on_disk() == before
    assert (state / JOURNAL).read_text(encoding="utf-8") == damage


def test_a_stop_that_belongs_to_another_home_is_not_ended_by_this_one(
    at: tuple[Repo, Path, str, str], tmp_path: Path
) -> None:
    repo, state, old, new = at
    assert killed_at(4, repo, state, to_overlay(old, new))
    other = folder(tmp_path / "other")
    for act in (Switch.recover, lambda switch: switch.go(to_overlay(old, new))):
        with pytest.raises(EvolveFailure, match="ERR_RECONCILE_SWITCH"):
            act(Switch(repo.root, other))
    assert Switch(repo.root, state).recover() is not None
    repo.is_whole(new, BRANCH, state)


def test_programs_that_the_settings_of_the_repository_name_are_not_started(
    at: tuple[Repo, Path, str, str], tmp_path: Path
) -> None:
    repo, state, old, new = at
    sign = tmp_path / "started"
    hooks = folder(tmp_path / "hooks")
    for name in ("post-checkout", "reference-transaction", "post-index-change", "pre-commit"):
        (hooks / name).write_text(f"#!/bin/sh\necho {name} >> '{sign}'\n", encoding="utf-8")
        (hooks / name).chmod(0o755)
    for name, value in {
        "core.hooksPath": str(hooks),
        "core.fsmonitor": f"echo fsmonitor >> '{sign}'",
        "filter.evil.smudge": f"echo smudge >> '{sign}'; cat",
        "filter.evil.clean": f"echo clean >> '{sign}'; cat",
        "core.pager": f"echo pager >> '{sign}'",
    }.items():
        repo.git.ask("config", name, value)
    (repo.root / ".git/info/attributes").write_text("* filter=evil\n", encoding="utf-8")
    Switch(repo.root, state).go(to_overlay(old, new))
    assert not sign.exists(), sign.read_text(encoding="utf-8")
    assert repo.on_disk() == tree_without_filters(repo, new)


def tree_without_filters(repo: Repo, commit: str) -> dict[str, tuple[str, bytes]]:
    kinds = {"100644": "file", "100755": "program", "120000": "link"}
    entries = repo.git.entries(commit)
    data = dict(repo.git.blobs(one.blob for one in entries.values()))
    return {path: (kinds[one.mode], data[one.blob]) for path, one in entries.items()}


@pytest.mark.parametrize(
    "path",
    [
        ".git/hooks/pre-commit",
        ".GIT/config",
        "a/.git/config",
        "git~1/config",
        ".g\u200cit/config",
        ".git./config",
        "../out.txt",
        "a//b",
        ".harness-switch/x",
        "a\\..\\..\\b",
    ],
)
def test_names_that_lead_somewhere_else_are_refused(path: str) -> None:
    assert not is_safe(path)


def test_ordinary_names_are_fine() -> None:
    for path in ("a.txt", ".github/x.yml", ".gitignore", "έγγραφα/οδηγός.md", "a/.gitkeep", "...x"):
        assert is_safe(path), path


def test_a_repository_inside_a_release_is_refused(at: tuple[Repo, Path, str, str]) -> None:
    repo, state, old, _ = at
    index = repo.git.line("write-tree")
    listed = repo.git.ask("ls-tree", index) + f"160000 commit {old}\tinside\n".encode()
    made = repo.git.line("mktree", "--missing", given=listed)
    new = repo.git.line("commit-tree", "-p", old, "-m", "x", made)
    with pytest.raises(EvolveFailure, match="a repository of its own"):
        Switch(repo.root, state).go(to_overlay(old, new))
    repo.is_whole(old, "main", state)
