"""The work folder (plan §11.3): the same start for every arm, and an honest copy of the rest."""

from __future__ import annotations

import os
import socket
import subprocess
from pathlib import Path

import pytest
from harness_eval.arena import workspace
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.isolate import AttemptFolders, build_env, make_folders, new_mark
from harness_eval.arena.workspace import copy_work, prepare_workspace


def start(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    (repo / "src").mkdir(parents=True)
    (repo / "src" / "κώδικας.py").write_text("x = 1\n", encoding="utf-8")
    (repo / ".gitignore").write_text("*.log\nsecret/\n", encoding="utf-8")
    (repo / "run.log").write_text("ignored, but part of the start\n", encoding="utf-8")
    (repo / "tool.sh").write_text("#!/bin/sh\n", encoding="utf-8")
    (repo / "tool.sh").chmod(0o755)
    return repo


def prepared(tmp_path: Path, repo: Path, **host: str) -> tuple[AttemptFolders, str]:
    folders = make_folders(tmp_path, new_mark())
    env = build_env({**os.environ, **host}, root=folders.root)
    return folders, prepare_workspace(repo, folders, env)


def git(folders: AttemptFolders, *args: str) -> str:
    env = build_env(os.environ, root=folders.root)
    done = subprocess.run(
        ["git", *args], cwd=folders.work, env=env, capture_output=True, text=True, check=True
    )
    return done.stdout


def test_every_arm_starts_from_the_same_commit_and_the_same_times(tmp_path: Path) -> None:
    repo = start(tmp_path)
    first, one = prepared(tmp_path, repo)
    os.utime(repo / "tool.sh", (5, 5))
    second, two = prepared(tmp_path, repo)

    assert one == two
    for folders in (first, second):
        paths = [p for p in folders.work.rglob("*") if ".git" not in p.parts]
        assert {path.stat().st_mtime for path in paths} == {1_767_225_600.0}
        assert git(folders, "status", "--porcelain", "--ignored") == ""
        assert git(folders, "log", "--format=%an %ae %aI %s") == (
            "arena arena@example.com 2026-01-01T00:00:00Z start state\n"
        )


def test_ignored_files_are_part_of_the_start_commit(tmp_path: Path) -> None:
    folders, _ = prepared(tmp_path, start(tmp_path))

    assert "run.log" in git(folders, "ls-files").split("\n")


def test_no_hook_and_no_template_of_this_computer_reaches_the_arm(tmp_path: Path) -> None:
    template = tmp_path / "template"
    (template / "hooks").mkdir(parents=True)
    (template / "hooks" / "pre-commit").write_text("#!/bin/sh\nexit 1\n", encoding="utf-8")
    (template / "hooks" / "pre-commit").chmod(0o755)

    folders, _ = prepared(tmp_path, start(tmp_path), GIT_TEMPLATE_DIR=str(template))

    assert not list(folders.work.glob(".git/hooks/*"))


def test_attributes_of_the_start_state_change_no_byte_and_run_no_filter(tmp_path: Path) -> None:
    repo = start(tmp_path)
    (repo / ".gitattributes").write_text("* text eol=crlf\n*.py filter=evil\n", encoding="utf-8")

    folders, _ = prepared(tmp_path, repo)

    assert (folders.work / "tool.sh").read_bytes() == b"#!/bin/sh\n"
    assert (folders.work / "src" / "κώδικας.py").read_bytes() == b"x = 1\n"


def test_a_start_state_that_got_a_repository_later_is_still_refused(tmp_path: Path) -> None:
    repo = start(tmp_path)
    (repo / ".git").mkdir()

    with pytest.raises(ArenaError, match="ERR_START_STATE_GIT"):
        prepared(tmp_path, repo)


def left_by_an_arm(tmp_path: Path) -> Path:
    work = tmp_path / "work"
    for name in (".git", "src/.git", "__pycache__", "node_modules/x", "target", "src/target"):
        (work / name).mkdir(parents=True)
        (work / name / "f.txt").write_text("x", encoding="utf-8")
    (work / "src" / "a.py").write_text("α = 1\n", encoding="utf-8")
    (work / "src" / "a.pyc").write_bytes(b"\0")
    (work / "run.sh").write_text("#!/bin/sh\n", encoding="utf-8")
    (work / "run.sh").chmod(0o711)
    (work / "empty").mkdir()
    (work / "link").symlink_to("/etc/hosts")
    return work


def test_the_copy_holds_the_work_without_the_repository_and_build_products(tmp_path: Path) -> None:
    target = tmp_path / "copy"

    notes = copy_work(left_by_an_arm(tmp_path), target)

    names = sorted(path.relative_to(target).as_posix() for path in target.rglob("*"))
    # A repository below the top is something that the arm made; the grader must see it.
    assert names == ["empty", "link", "run.sh", "src", "src/.git", "src/.git/f.txt", "src/a.py"]
    assert notes == []
    assert (target / "link").readlink() == Path("/etc/hosts")
    assert (target / "run.sh").stat().st_mode & 0o777 == 0o755
    assert (target / "src" / "a.py").stat().st_mode & 0o777 == 0o644


def test_a_file_and_a_folder_without_rights_are_copied_all_the_same(tmp_path: Path) -> None:
    work = left_by_an_arm(tmp_path)
    (work / "src" / "a.py").chmod(0)
    (work / "src").chmod(0)

    copy_work(work, tmp_path / "copy")

    assert (tmp_path / "copy" / "src" / "a.py").read_text(encoding="utf-8") == "α = 1\n"


def test_a_pipe_is_named_and_never_opened(tmp_path: Path) -> None:
    work = left_by_an_arm(tmp_path)
    os.mkfifo(work / "pipe")  # reading it would wait for ever

    notes = copy_work(work, tmp_path / "copy")

    assert notes == ["ERR_SPECIAL_FILE: pipe is no file; not copied"]


def test_a_socket_is_named_too(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "w").mkdir()
    monkeypatch.chdir(tmp_path / "w")  # the path of a socket must be short
    with socket.socket(socket.AF_UNIX) as server:
        server.bind("s")
        assert "ERR_SPECIAL_FILE: s" in copy_work(tmp_path / "w", tmp_path / "copy")[0]


def test_a_work_folder_that_is_gone_or_a_link_is_an_error_of_the_arm(tmp_path: Path) -> None:
    (tmp_path / "elsewhere").mkdir()
    (tmp_path / "link").symlink_to(tmp_path / "elsewhere")

    for source in (tmp_path / "gone", tmp_path / "link"):
        with pytest.raises(ArenaError, match="ERR_WORKSPACE_UNREADABLE"):
            copy_work(source, tmp_path / "copy")


def test_a_work_folder_that_is_too_large_is_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = tmp_path / "work"
    work.mkdir()
    for number in range(4):
        (work / f"{number}.txt").write_text("12345", encoding="utf-8")
    monkeypatch.setattr(workspace, "MAX_COPY_FILES", 3)
    with pytest.raises(ArenaError, match="ERR_WORKSPACE_LIMIT"):
        copy_work(work, tmp_path / "one")
    monkeypatch.setattr(workspace, "MAX_COPY_FILES", 4)
    monkeypatch.setattr(workspace, "MAX_COPY_BYTES", 19)
    with pytest.raises(ArenaError, match="ERR_WORKSPACE_LIMIT"):
        copy_work(work, tmp_path / "two")
    monkeypatch.setattr(workspace, "MAX_COPY_BYTES", 20)
    assert copy_work(work, tmp_path / "three") == []
