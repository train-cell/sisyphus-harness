"""The place of an attempt (card M0.4 item 2, plan §8.6): its folders, and an environment in which
nothing of the user arrives."""

from __future__ import annotations

import os
import secrets
import stat
import subprocess
import sys
from pathlib import Path

import pytest
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.isolate import (
    RunPlace,
    build_env,
    check_layout,
    clean_path,
    make_folders,
    new_mark,
)

ALLOWED = {
    "PATH", "HOME", "TMPDIR", "APP_HOME", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "NO_COLOR",
    "PYTHONDONTWRITEBYTECODE", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TERMINAL_PROMPT",
    "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE", "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL", "GIT_COMMITTER_DATE",
}  # fmt: skip


def host(value: str) -> dict[str, str]:
    """What a developer's shell may hold: keys, proxies, settings of git, Python and tools."""
    names = (
        "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GH_TOKEN", "AWS_PROFILE", "SSH_AUTH_SOCK",
        "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "GIT_DIR", "GIT_WORK_TREE", "GIT_SSH_COMMAND",
        "GIT_ASKPASS", "PYTHONPATH", "PYTHONSTARTUP", "PYTHONHOME", "NODE_OPTIONS", "VIRTUAL_ENV",
        "UV_CACHE_DIR", "DYLD_INSERT_LIBRARIES", "LD_PRELOAD", "XDG_CONFIG_HOME", "CARGO_HOME",
        "USER", "LOGNAME", "PWD", "OLDPWD", "BASH_ENV", "ENV", "EDITOR", "ΜΥΣΤΙΚΟ",
    )  # fmt: skip
    return dict.fromkeys(names, value) | {"PATH": "/usr/bin:/bin", "HOME": value, "TMPDIR": value}


def test_the_environment_holds_nothing_but_the_allowed_names(tmp_path: Path) -> None:
    planted = secrets.token_hex(12)

    env = build_env(host(planted) | {"LC_ALL": "el_GR.UTF-8"}, root=tmp_path)

    assert set(env) <= ALLOWED
    assert planted not in "".join(env.values())
    assert env["LC_ALL"] == "el_GR.UTF-8"
    folders = {env[name] for name in ("HOME", "TMPDIR", "APP_HOME")}
    assert folders == {str(tmp_path / name) for name in ("home", "tmp", "app_home")}


def test_a_program_of_an_attempt_sees_no_setting_of_the_users_git(tmp_path: Path) -> None:
    home = tmp_path / "user"
    (home / ".config" / "git").mkdir(parents=True)
    for place in (home / ".gitconfig", home / ".config" / "git" / "config"):
        place.write_text("[user]\n\tname = planted-user\n", encoding="utf-8")
    folders = make_folders(tmp_path, new_mark())
    env = build_env({**os.environ, "HOME": str(home)}, root=folders.root)
    # Even an arm that gets a home with such a file sees nothing of it: git reads none.
    (folders.home / ".gitconfig").write_text("[user]\n\tname = planted-user\n", encoding="utf-8")

    seen = subprocess.run(
        ["git", "config", "--list"], env=env, cwd=folders.work, capture_output=True, check=False
    )

    assert b"planted-user" not in seen.stdout


def test_the_search_path_has_no_relative_entry_and_not_the_runners_own(tmp_path: Path) -> None:
    own = str(Path(sys.prefix) / "bin")

    cleaned = clean_path(os.pathsep.join(["", ".", "tools", own, "/usr/bin", str(tmp_path)]))

    assert cleaned.split(os.pathsep) == ["/usr/bin", str(tmp_path)]
    assert clean_path("") == os.defpath


def test_every_attempt_gets_new_private_folders(tmp_path: Path) -> None:
    first, second = (make_folders(tmp_path, new_mark()) for _ in range(2))

    assert first.root != second.root
    for folder in (first.root, first.work, first.home, first.tmp, first.app_home):
        assert stat.S_IMODE(folder.stat().st_mode) == 0o700
    with pytest.raises(FileExistsError):
        make_folders(tmp_path, first.root.name)


@pytest.mark.parametrize(
    ("suite", "out", "tmp"),
    [
        ("s", "s", "t"),
        ("s", "s/out", "t"),
        ("s/in", "s", "t"),
        ("s", "o", "s/tmp"),
        ("s/in", "o", "s"),
        ("s", "o", "o/tmp"),
        ("s", "t/out", "t"),
    ],
)
def test_folders_that_lie_in_each_other_are_refused(
    tmp_path: Path, suite: str, out: str, tmp: str
) -> None:
    with pytest.raises(ArenaError, match="ERR_FOLDER_OVERLAP"):
        check_layout(tmp_path / suite, tmp_path / out, tmp_path / tmp)


def test_attempts_do_not_run_inside_the_repository_of_the_suite(tmp_path: Path) -> None:
    # An arm that goes up from its work folder would find the suite and its answers.
    suite = tmp_path / "repository" / "evals" / "dev"
    suite.mkdir(parents=True)
    (tmp_path / "repository" / ".git").mkdir()

    with pytest.raises(ArenaError, match="going up"):
        check_layout(suite, tmp_path / "out", tmp_path / "repository" / ".cache" / "arena")
    check_layout(suite, tmp_path / "repository" / "results", tmp_path / "elsewhere")


def test_the_folder_of_a_run_is_new_for_each_attempt_and_goes_away_with_all_it_holds(
    tmp_path: Path,
) -> None:
    place = RunPlace(tmp_path / "base", secrets.token_hex(16))
    first = place.open()
    (first / "attempt-old").mkdir()
    (first / "attempt-old" / "answer.toml").write_text("x", encoding="utf-8")

    second = place.open()

    assert (second, second.name) == (first, place.mark)
    assert list(second.iterdir()) == []
    assert stat.S_IMODE(second.stat().st_mode) == 0o700
    assert place.close() == []
    assert list(place.base.iterdir()) == []
    assert place.close() == []


@pytest.mark.parametrize("token", ["", "..", "../../home", "a" * 31, "A" * 32])
def test_a_run_token_that_is_not_ours_never_becomes_a_path(tmp_path: Path, token: str) -> None:
    with pytest.raises(ArenaError, match="ERR_JOURNAL_CORRUPT"):
        RunPlace(tmp_path, token)
