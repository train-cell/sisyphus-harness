"""One commit read out of the objects of git, compared with what git itself says."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import Entry, Git, blob_id, tree_id
from harness_eval.core.tree import lay

WHO = {
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_AUTHOR_NAME": "test",
    "GIT_AUTHOR_EMAIL": "test@example.com",
    "GIT_COMMITTER_NAME": "test",
    "GIT_COMMITTER_EMAIL": "test@example.com",
    "PATH": os.environ["PATH"],
}


def git(folder: Path, *words: str) -> str:
    done = subprocess.run(
        ["git", "-C", str(folder), *words], env=WHO, capture_output=True, text=True, check=True
    )
    return done.stdout.strip()


def repository(folder: Path, *init: str) -> Path:
    folder.mkdir()
    git(folder, "init", "-q", "-b", "main", *init)
    for name in ("a/b.txt", "a.b", "a-c", "a/β/γάμμα.txt", "z"):
        place = folder / name
        place.parent.mkdir(parents=True, exist_ok=True)
        place.write_text(f"{name} λέξη\n", encoding="utf-8")
    (folder / "run.sh").write_text("#!/bin/sh\n")
    (folder / "run.sh").chmod(0o755)
    (folder / "link").symlink_to("a/b.txt")
    git(folder, "add", "-A")
    git(folder, "commit", "-q", "-m", "one")
    return folder


@pytest.mark.parametrize("form", ["sha1", "sha256"])
def test_the_files_and_the_id_of_a_commit_are_those_of_git(tmp_path: Path, form: str) -> None:
    root = repository(tmp_path / "project", f"--object-format={form}")
    ours = Git(root)
    commit = ours.commit()
    assert commit == git(root, "rev-parse", "HEAD")
    tree = ours.entries(commit)
    assert sorted(tree) == ["a-c", "a.b", "a/b.txt", "a/β/γάμμα.txt", "link", "run.sh", "z"]
    assert {path: tree[path].mode for path in ("a.b", "run.sh", "link")} == {
        "a.b": "100644",
        "run.sh": "100755",
        "link": "120000",
    }
    data = "z λέξη\n".encode()
    assert blob_id(data, commit) == tree["z"].blob
    # `a.b` and `a-c` stand around the folder `a` in the order of git.
    assert tree_id(tree) == ours.tree_of(commit) == git(root, "rev-parse", "HEAD^{tree}")
    tree["z"] = Entry("100755", tree["z"].blob)
    assert tree_id(tree) != ours.tree_of(commit)


def test_the_folder_has_the_files_of_the_commit_and_nothing_later(tmp_path: Path) -> None:
    root = repository(tmp_path / "project")
    (root / "z").write_text("changed and not committed\n")
    (root / "new").write_text("not committed\n")
    ours = Git(root)
    lay(ours, ours.entries(ours.commit()), tmp_path / "laid")
    laid = tmp_path / "laid"
    assert (laid / "z").read_text(encoding="utf-8") == "z λέξη\n"
    assert not (laid / "new").exists()
    assert (laid / "link").readlink() == Path("a/b.txt")
    assert (laid / "run.sh").stat().st_mode & 0o777 == 0o755
    assert (laid / "z").stat().st_mode & 0o777 == 0o644


def test_no_program_that_the_settings_of_the_repository_name_is_started(tmp_path: Path) -> None:
    root = repository(tmp_path / "project")
    mark = tmp_path / "started"
    (root / ".gitattributes").write_text("* filter=spy\n")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "two")
    spy = f"touch '{mark}'; cat"
    for key in ("filter.spy.smudge", "filter.spy.clean", "core.fsmonitor", "core.sshCommand"):
        git(root, "config", key, spy)
    for hook in ("post-checkout", "reference-transaction", "post-index-change"):
        place = root / ".git/hooks" / hook
        place.parent.mkdir(exist_ok=True)
        place.write_text(f"#!/bin/sh\ntouch '{mark}'\n")
        place.chmod(0o755)
    ours = Git(root)
    lay(ours, ours.entries(ours.commit()), tmp_path / "laid")
    assert not mark.exists()
    assert (tmp_path / "laid/z").read_text(encoding="utf-8") == "z λέξη\n"


def test_another_object_does_not_stand_in_for_the_real_one(tmp_path: Path) -> None:
    root = repository(tmp_path / "project")
    real = git(root, "rev-parse", "HEAD:z")
    (tmp_path / "other").write_text("something else\n")
    other = git(root, "hash-object", "-w", str(tmp_path / "other"))
    git(root, "replace", real, other)
    assert dict(Git(root).blobs([real])) == {real: "z λέξη\n".encode()}


def test_a_folder_without_a_commit_has_no_base(tmp_path: Path) -> None:
    """Also when it lies in the folder of another project."""
    empty = repository(tmp_path / "around") / "empty"
    empty.mkdir()
    with pytest.raises(CoreError) as caught:
        Git(empty).commit()
    assert caught.value.code == "ERR_GIT"
    git(empty, "init", "-q")
    with pytest.raises(CoreError):
        Git(empty).commit()


def test_a_repository_without_one_of_its_files_is_no_base(tmp_path: Path) -> None:
    root = repository(tmp_path / "project")
    blob = git(root, "rev-parse", "HEAD:z")
    (root / ".git/objects" / blob[:2] / blob[2:]).unlink()
    ours = Git(root)
    with pytest.raises(CoreError) as caught:
        lay(ours, ours.entries(ours.commit()), tmp_path / "laid")
    assert caught.value.code == "ERR_GIT"


def test_a_repository_inside_of_the_base_cannot_be_laid_out(tmp_path: Path) -> None:
    root = repository(tmp_path / "project")
    commit = git(root, "rev-parse", "HEAD")
    git(root, "update-index", "--add", "--cacheinfo", f"160000,{commit},inside")
    git(root, "commit", "-q", "-m", "a repository inside")
    ours = Git(root)
    with pytest.raises(CoreError) as caught:
        lay(ours, ours.entries(ours.commit()), tmp_path / "laid")
    assert caught.value.code == "ERR_BASE"
