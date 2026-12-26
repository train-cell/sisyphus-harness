"""What somebody has made of a folder: everything on the disk is looked at, not what git shows."""

from __future__ import annotations

import os
import socket
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_eval.core.objects import Entry, Git
from harness_eval.core.tree import CHANGED, GONE, MODE, NEW, STRANGE, Difference, lay, look
from tests.harness_eval.core.test_objects import repository

Made = tuple[Path, dict[str, Entry]]


@pytest.fixture
def laid(tmp_path: Path) -> Made:
    ours = Git(repository(tmp_path / "project"))
    tree = ours.entries(ours.commit())
    lay(ours, tree, tmp_path / "laid")
    return tmp_path / "laid", tree


def test_a_folder_that_nobody_has_touched_is_the_base(laid: Made) -> None:
    folder, tree = laid
    assert look(folder, tree) == []


def _pipe(folder: Path) -> None:
    os.mkfifo(folder / "x")


def _socket(folder: Path) -> None:
    before = Path.cwd()
    os.chdir(folder)
    try:
        with socket.socket(socket.AF_UNIX) as one:
            one.bind("x")
    finally:
        os.chdir(before)


def _inside(folder: Path) -> None:
    (folder / "x/.GIT").mkdir(parents=True)
    (folder / "x/.GIT/HEAD").write_text("ref: refs/heads/main\n")


def _ignored(folder: Path) -> None:
    (folder / ".gitignore").write_text("x\n")
    (folder / "x").write_text("hidden from git\n")


def _by_a_link(folder: Path) -> None:
    (folder / "z").unlink()
    (folder / "z").symlink_to("a.b")


def _folder_by_a_link(folder: Path) -> None:
    (folder / "a").rename(folder.parent / "elsewhere")
    (folder / "a").symlink_to(folder.parent / "elsewhere")


def _second_name(folder: Path) -> None:
    os.link(folder / "z", folder / "x")


LOST = [Difference("a/b.txt", GONE), Difference("a/β/γάμμα.txt", GONE)]
KINDS: list[tuple[str, Callable[[Path], object], list[Difference]]] = [
    ("other bytes", lambda at: (at / "z").write_text("x"), [Difference("z", CHANGED)]),
    ("a program", lambda at: (at / "z").chmod(0o744), [Difference("z", MODE)]),
    ("no program", lambda at: (at / "run.sh").chmod(0o644), [Difference("run.sh", MODE)]),
    ("a new file", lambda at: (at / "a/νέο").write_text(""), [Difference("a/νέο", NEW)]),
    ("no file", lambda at: (at / "z").unlink(), [Difference("z", GONE)]),
    ("a new link", lambda at: (at / "x").symlink_to("/etc"), [Difference("x", STRANGE)]),
    ("a second name", _second_name, [Difference("x", STRANGE), Difference("z", STRANGE)]),
    ("an empty folder", lambda at: (at / "x").mkdir(), [Difference("x", STRANGE)]),
    ("a pipe", _pipe, [Difference("x", STRANGE)]),
    ("a socket", _socket, [Difference("x", STRANGE)]),
    ("a repository", _inside, [Difference("x/.GIT", STRANGE)]),
    ("a file that git ignores", _ignored, [Difference(".gitignore", NEW), Difference("x", NEW)]),
    ("a link for a file", _by_a_link, [Difference("z", STRANGE)]),
    ("a link for a folder", _folder_by_a_link, [Difference("a", STRANGE), *LOST]),
]  # fmt: skip


@pytest.mark.parametrize(
    ("make", "found"), [one[1:] for one in KINDS], ids=[one[0] for one in KINDS]
)
def test_every_kind_of_difference_is_seen(
    laid: Made, make: Callable[[Path], object], found: list[Difference]
) -> None:
    folder, tree = laid
    make(folder)
    assert look(folder, tree) == found


def test_the_folders_of_the_tools_count_only_where_they_stand(laid: Made) -> None:
    folder, tree = laid
    for place in ("node_modules/x", "a/node_modules/x"):
        (folder / place).parent.mkdir()
        (folder / place).write_text("")
    assert look(folder, tree, {"node_modules"}) == [Difference("a/node_modules/x", NEW)]


def test_a_link_with_another_target_is_seen(laid: Made) -> None:
    folder, tree = laid
    (folder / "link").unlink()
    (folder / "link").symlink_to("/etc/passwd")
    assert look(folder, tree) == [Difference("link", STRANGE)]
