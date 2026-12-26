"""Once Ring 0 is sealed, no landing changes it, and nothing of a refused branch has started."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest
from harness_dev import ring0
from tests.conftest import REPO
from tests.test_land import git, land, write_trace
from tests.test_land import project as project
from tests.traces import commit


def seal_main(root: Path) -> str:
    """A sealed copy. The real repository is never sealed here."""
    assert root != REPO
    text = ring0.render(ring0.digests(root))
    (root / ring0.SEAL).write_text(text, encoding="utf-8")
    commit(root, "the owner has sealed Ring 0")
    return text


def test_after_the_seal_a_chunk_beside_ring0_still_lands(project: Path) -> None:
    seal_main(project)
    done = land(project)
    assert done.returncode == 0, done.stdout + done.stderr
    assert ring0.differences(project) == []


LICENSES = "policy/licenses.toml"


def bring(root: Path, how: str) -> None:
    """One change of Ring 0, in a branch that knows the seal."""
    judge = root / "scripts/harness_dev/ring0.py"
    if how in {"a change", "a seal that fits", "no seal", "a judge that says yes"}:
        with (root / LICENSES).open("a", encoding="utf-8") as handle:
            handle.write("# change\n")
    if how == "a seal that fits":
        text = ring0.render(ring0.digests(root))
        (root / ring0.SEAL).write_text(text, encoding="utf-8")
    elif how == "no seal":
        (root / ring0.SEAL).unlink()
    elif how == "a judge that says yes":
        judge.write_text("print('fine')\n", encoding="utf-8")
    elif how == "a new file":
        (root / "policy/more.toml").write_text("x = 1\n", encoding="utf-8")
    elif how == "a hidden new file":
        # Git has it all the same, because somebody added it by force.
        (root / ".gitignore").write_text("policy/more.toml\n", encoding="utf-8")
        (root / "policy/more.toml").write_text("x = 1\n", encoding="utf-8")
        git(root, "add", "-f", "policy/more.toml")
    elif how == "a list without it":
        (root / ring0.RULES).write_text("version = 1\npaths = []\n", encoding="utf-8")
    elif how == "another name":
        git(root, "mv", LICENSES, "licenses.toml")
    elif how == "a link":
        shutil.move(root / LICENSES, root / "licenses.toml")
        (root / LICENSES).symlink_to("../licenses.toml")
    elif how == "no right to start it":
        (root / "scripts/seal_ring0.sh").chmod(0o644)
    elif how == "a repository inside":
        # Nothing of it is on the disk, until somebody asks git for it.
        (root / "policy/more").mkdir()
        head = git(root, "rev-parse", "HEAD")
        git(root, "update-index", "--add", "--cacheinfo", f"160000,{head},policy/more")


@pytest.mark.parametrize(
    ("how", "named"),
    [
        ("a change", LICENSES),
        ("a new file", "policy/more.toml"),
        ("a hidden new file", "policy/more.toml"),
        ("a list without it", ring0.RULES),
        ("another name", LICENSES),
        ("a link", LICENSES),
        ("a seal that fits", ring0.SEAL),
        ("no seal", ring0.SEAL),
        ("a judge that says yes", "scripts/harness_dev/ring0.py"),
        ("no right to start it", "scripts/seal_ring0.sh"),
        ("a repository inside", "policy/more"),
    ],
)
def test_after_the_seal_no_landing_changes_ring0(project: Path, how: str, named: str) -> None:
    seal_main(project)
    git(project, "checkout", "-q", "build/M0.1")
    git(project, "merge", "-q", "--no-edit", "main")
    bring(project, how)
    commit(project, "M0.1: change")
    git(project, "checkout", "-q", "main")
    before = git(project, "rev-parse", "main")
    done = land(project)
    said = done.stdout + done.stderr
    assert done.returncode != 0 and "Ring 0 is sealed" in said and named in said.splitlines(), said
    assert git(project, "rev-parse", "main") == before
    # Nothing of the branch has run yet, not even its setup.
    assert not (project / ".cache/land-setup.log").exists()


def test_a_branch_starts_no_filter_of_the_person_before_it_is_judged(
    project: Path, tmp_path: Path
) -> None:
    """The settings of a person name `git-lfs`, and a branch can say which address it asks."""
    seal_main(project)
    git(project, "checkout", "-q", "build/M0.1")
    git(project, "merge", "-q", "--no-edit", "main")
    (project / ".gitattributes").write_text("*.bin filter=lfs\n", encoding="utf-8")
    (project / "one.bin").write_text("one\n", encoding="utf-8")
    git(project, "add", ".gitattributes", "one.bin")
    commit(project, "M0.1: change")
    git(project, "checkout", "-q", "main")
    ran = tmp_path / "ran"
    for how in ("smudge", "process"):
        git(project, "config", f"filter.lfs.{how}", f"touch '{ran}'; cat")
    done = land(project)
    said = done.stdout + done.stderr
    assert done.returncode != 0 and "Ring 0 is sealed" in said, said
    assert not ran.exists()


@pytest.mark.parametrize("name", ["policy/RING0.sha256", "Policy/Ring0.SHA256"])
def test_no_landing_brings_the_first_seal(project: Path, name: str) -> None:
    """Only the owner says that Ring 0 is right. A seal that a branch has written would say it too,
    and it even fits. A disk that ignores case finds it under another spelling as well."""
    if name != ring0.SEAL and not (project / "POLICY").exists():
        pytest.skip("on this disk another spelling is another file, and no seal")
    git(project, "checkout", "-q", "build/M0.1")
    text = ring0.render(ring0.digests(project))
    blob = subprocess.run(
        ["git", "-C", str(project), "hash-object", "-w", "--stdin"],
        input=text,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    git(project, "update-index", "--add", "--cacheinfo", f"100644,{blob},{name}")
    git(project, "commit", "-q", "--no-verify", "-m", "M0.1: change")
    git(project, "checkout", "-q", "-f", "main")
    before = git(project, "rev-parse", "main")
    done = land(project)
    said = done.stdout + done.stderr
    assert done.returncode != 0 and "only the owner seals Ring 0" in said, said
    assert git(project, "rev-parse", "main") == before
    assert not (project / ".cache/land-setup.log").exists()


def test_after_the_seal_nothing_lands_on_a_ring0_that_does_not_fit(project: Path) -> None:
    """Somebody has changed main itself. Only a new seal of the owner says that this is right."""
    seal_main(project)
    with (project / LICENSES).open("a", encoding="utf-8") as handle:
        handle.write("# change\n")
    commit(project, "without a new seal")
    done = land(project)
    said = done.stdout + done.stderr
    assert done.returncode != 0 and f"changed: {LICENSES}" in said, said
    assert not (project / ".cache/land-setup.log").exists()


def test_a_tag_with_the_name_of_main_does_not_hide_the_seal(project: Path) -> None:
    """Git would take the tag for main, and that commit had no seal yet."""
    git(project, "tag", "main")
    seal_main(project)
    git(project, "checkout", "-q", "build/M0.1")
    git(project, "merge", "-q", "--no-edit", "refs/heads/main")
    bring(project, "no seal")
    commit(project, "M0.1: change")
    git(project, "checkout", "-q", "main", "--")
    before = git(project, "rev-parse", "refs/heads/main")
    assert land(project).returncode != 0
    assert git(project, "rev-parse", "refs/heads/main") == before


@pytest.mark.parametrize("sealed", [True, False])
def test_a_refused_branch_has_started_no_hook(project: Path, sealed: bool) -> None:
    """`scripts/setup.sh` lets git take its hooks from `.githooks` of the folder in which it works,
    and a merge puts the ones of the branch there."""
    git(project, "config", "core.hooksPath", ".githooks")
    if sealed:
        seal_main(project)
    git(project, "checkout", "-q", "build/M0.1")
    git(project, "merge", "-q", "--no-edit", "main")
    write_trace(project, Reviews="")
    (project / ".githooks").mkdir()
    # Git starts `touch 0` after a merge, and `touch 0 0` after a look that has written its index.
    for name in ("post-merge", "post-index-change"):
        (project / ".githooks" / name).symlink_to("/usr/bin/touch")
    quiet = ("-c", "core.hooksPath=/dev/null")
    git(project, *quiet, "add", "-A")
    git(project, *quiet, "commit", "-q", "-m", "M0.1: change")
    git(project, *quiet, "checkout", "-q", "main")
    own = project / ".worktrees/M0.1"
    git(project, *quiet, "worktree", "add", "-q", str(own), "build/M0.1")
    # Git has to read this one again, so it writes its index.
    os.utime(own / "work.txt", (2_000_000_000, 2_000_000_000))
    assert land(project).returncode != 0
    assert not (own / "0").exists(), "in the folder of the branch"
    assert not (project / ".worktrees/_merge/0").exists(), "in the folder of the merge"
    # The next landing begins by tidying up what this one has left there.
    assert land(project).returncode != 0
    assert not (project / ".worktrees/_merge/0").exists(), "at the second try"
