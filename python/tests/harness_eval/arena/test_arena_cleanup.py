"""Removing what an arm left (plan §11.3): whatever it did to its folder, the next one is clean."""

from __future__ import annotations

import os
import stat
import sys
from pathlib import Path

import pytest
from harness_eval.arena.cleanup import remove_tree, set_aside
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.watch import changed, snapshot


def full(tmp_path: Path) -> Path:
    root = tmp_path / "attempt"
    (root / "work" / "deep").mkdir(parents=True)
    (root / "work" / "deep" / "file.txt").write_text("x", encoding="utf-8")
    return root


def test_a_missing_folder_is_removed_already(tmp_path: Path) -> None:
    remove_tree(tmp_path / "nothing")


def test_folders_without_any_right_are_removed(tmp_path: Path) -> None:
    root = full(tmp_path)
    (root / "work" / "deep").chmod(0)
    (root / "work").chmod(0)
    root.chmod(0)

    remove_tree(root)

    assert not root.exists()


@pytest.mark.skipif(sys.platform != "darwin", reason="this mark on files exists on macOS")
def test_files_marked_as_immutable_are_removed(tmp_path: Path) -> None:
    assert sys.platform == "darwin"
    root = full(tmp_path)
    os.chflags(root / "work" / "deep" / "file.txt", stat.UF_IMMUTABLE)
    os.chflags(root / "work", stat.UF_IMMUTABLE | stat.UF_APPEND)

    remove_tree(root)

    assert not root.exists()


@pytest.mark.parametrize(("name", "deep"), [("a" * 40, 400), ("a", 1_500)])
def test_folders_deeper_than_any_path_may_be_are_removed(
    tmp_path: Path, name: str, deep: int
) -> None:
    root = full(tmp_path)
    before = Path.cwd()
    os.chdir(root / "work")
    try:
        for _ in range(deep):
            Path(name).mkdir()
            os.chdir(name)
    finally:
        os.chdir(before)

    remove_tree(root)

    assert not root.exists()


@pytest.mark.parametrize(
    ("step", "deep", "name"),
    [("a" * 50, 10, "ά" * 250), ("ά" * 60, 30, "ω" * 255), ("界" * 150, 6, "界" * 250)],
    ids=["a Greek name in deep folders", "Greek folders", "Chinese folders"],
)
def test_a_name_of_many_bytes_in_a_deep_folder_is_removed(
    tmp_path: Path, step: str, deep: int, name: str
) -> None:
    """A name has at most 255 letters, and a Greek letter is two bytes. So a folder that a path
    still reaches can hold a name that none reaches."""
    root = full(tmp_path)
    here = os.open(root, os.O_RDONLY)
    for _ in range(deep):
        os.mkdir(step, dir_fd=here)
        inner = os.open(step, os.O_RDONLY, dir_fd=here)
        os.close(here)
        here = inner
        os.close(os.open(name, os.O_CREAT | os.O_WRONLY, 0o400, dir_fd=here))
    os.close(here)

    remove_tree(root)

    assert not root.exists()


def test_what_cannot_be_removed_is_told_by_its_name_and_never_taken_for_gone(
    tmp_path: Path,
) -> None:
    """The folder above it belongs to somebody else, so nobody can take a name out of it."""
    above = tmp_path / "above"
    above.mkdir()
    folder, file = full(above), above / "file.txt"
    file.write_text("x", encoding="utf-8")
    above.chmod(0o500)
    try:
        for place in (folder, file):
            with pytest.raises(ArenaError, match=f"{place.name} could not be removed") as refused:
                remove_tree(place)
            assert refused.value.code == "ERR_CLEANUP_FAILED"
            # Where it lies is not said: the word goes into a report that others read.
            assert str(tmp_path) not in str(refused.value)
    finally:
        above.chmod(0o700)


def test_links_are_removed_and_never_followed(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("mine", encoding="utf-8")
    outside.chmod(0o500)
    root = full(tmp_path)
    (root / "work" / "link").symlink_to(outside)
    replaced = tmp_path / "replaced"
    replaced.symlink_to(outside)

    remove_tree(root)
    remove_tree(replaced)

    assert not root.exists()
    assert not replaced.is_symlink()
    assert (outside / "keep.txt").read_text(encoding="utf-8") == "mine"
    assert stat.S_IMODE(outside.stat().st_mode) == 0o500
    outside.chmod(0o700)


def test_what_is_moved_aside_cannot_be_opened_by_the_next_arm(tmp_path: Path) -> None:
    root = full(tmp_path)

    place = set_aside(root, tmp_path)

    assert not root.exists()
    assert place.name == "attempt"
    assert stat.S_IMODE(place.parent.stat().st_mode) == 0
    place.parent.chmod(0o700)
    assert (place / "work" / "deep" / "file.txt").exists()


def test_a_write_with_the_same_size_and_the_old_time_is_noticed(tmp_path: Path) -> None:
    root = full(tmp_path)
    file = root / "work" / "deep" / "file.txt"
    before = snapshot([root])
    times = file.stat()

    file.write_text("y", encoding="utf-8")
    os.utime(file, ns=(times.st_atime_ns, times.st_mtime_ns))

    assert changed(before, snapshot([root])) == [str(file)]


def test_new_removed_and_renamed_files_and_changed_rights_are_noticed(tmp_path: Path) -> None:
    root = full(tmp_path)
    (root / "a").write_text("1", encoding="utf-8")
    (root / "b").write_text("2", encoding="utf-8")
    before = snapshot([root])

    (root / "a").unlink()
    (root / "b").chmod(0o755)
    (root / "work").chmod(0o711)
    (root / "νέο").write_text("3", encoding="utf-8")
    (root / "folder").mkdir()

    names = [Path(path).name for path in changed(before, snapshot([root]))]
    assert names == ["a", "b", "folder", "work", "νέο"]


def test_reading_and_files_of_the_runner_are_no_change(tmp_path: Path) -> None:
    root = full(tmp_path)
    own = root / "attempts.jsonl"
    before = snapshot([root], skip=[own])

    (root / "work" / "deep" / "file.txt").read_text(encoding="utf-8")
    own.write_text("line", encoding="utf-8")

    assert changed(before, snapshot([root], skip=[own])) == []
    assert snapshot([tmp_path / "not there"]) == {}


def test_a_watched_folder_that_cannot_be_read_is_an_error_and_no_gap(tmp_path: Path) -> None:
    root = full(tmp_path)
    (root / "work").chmod(0)
    try:
        with pytest.raises(Exception, match="ERR_WATCH_UNREADABLE"):
            snapshot([root])
    finally:
        (root / "work").chmod(0o700)
