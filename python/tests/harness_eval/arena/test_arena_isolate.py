"""Isolation of one attempt (plan §11.3, card M0.4 item 2): folders, environment, process group.

The arms here are our own tiny Python scripts. Nothing foreign is started. Fake secrets are built
at run time, so no key appears in this file.
"""

from __future__ import annotations

import calendar
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from harness_eval.arena.isolate import (
    IsolationError,
    RunResult,
    build_env,
    changed_outside,
    isolated_attempt,
    prepare_workspace,
    run_bounded,
    snapshot,
)


def fake_secret(name: str) -> str:
    """A value that looks like a key, built at run time, never written in this file."""
    return "".join(["sk", "-", name.lower().replace("_", ""), "-", "x" * 24])


def python_arm(code: str) -> list[str]:
    return [sys.executable, "-c", code]


def run(
    argv: list[str],
    log: Path,
    *,
    deadline: float = 20.0,
    limit: int = 1 << 20,
    stdin: str | None = None,
    env: dict[str, str] | None = None,
) -> RunResult:
    log.mkdir(parents=True, exist_ok=True)
    return run_bounded(
        argv,
        cwd=log,
        env=env or {"PATH": os.environ["PATH"]},
        deadline_s=deadline,
        grace_s=0.5,
        output_limit=limit,
        log_dir=log,
        stdin_text=stdin,
    )


def wait_gone(pid: int, seconds: float = 5.0) -> bool:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        time.sleep(0.05)
    return False


def test_each_attempt_gets_its_own_folders_and_a_git_copy_of_the_repo(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "total.py").write_text("def total(xs):\n    return 0\n", encoding="utf-8")

    with (
        isolated_attempt(tmp_path / "base") as first,
        isolated_attempt(tmp_path / "base") as second,
    ):
        prepare_workspace(repo, first)
        prepare_workspace(repo, second)

        assert first.root != second.root
        assert len({first.home, second.home, first.tmp, second.tmp, first.app_home}) == 5
        assert (first.work / "total.py").read_text(encoding="utf-8").startswith("def total")
        log = subprocess.run(
            ["git", "-C", str(first.work), "log", "--format=%an|%ae|%at"],
            capture_output=True,
            text=True,
            env={"PATH": os.environ["PATH"], "GIT_CONFIG_GLOBAL": os.devnull},
            check=True,
        ).stdout.strip()
        assert log == f"arena|arena@example.com|{calendar.timegm((2026, 1, 1, 0, 0, 0))}"


def test_the_environment_is_built_from_an_allowlist_only() -> None:
    planted = [
        fake_secret("ANTHROPIC_API_KEY"),
        fake_secret("OPENAI_API_KEY"),
        fake_secret("GITHUB_TOKEN"),
    ]
    host = {
        "PATH": "/usr/bin:/bin",
        "LANG": "C.UTF-8",
        "ANTHROPIC_API_KEY": fake_secret("ANTHROPIC_API_KEY"),
        "OPENAI_API_KEY": fake_secret("OPENAI_API_KEY"),
        "GITHUB_TOKEN": fake_secret("GITHUB_TOKEN"),
        "HTTPS_PROXY": "http://proxy.example.com:8080",
        "SSH_AUTH_SOCK": "/tmp/agent.sock",
        "HOME": "/Users/example",
    }

    env = build_env(host, root=Path("/tmp/attempt-x"), extra={})

    assert env["PATH"] == "/usr/bin:/bin"
    assert env["HOME"] == "/tmp/attempt-x/home"
    assert env["TMPDIR"] == "/tmp/attempt-x/tmp"
    assert env["APP_HOME"] == "/tmp/attempt-x/app_home"
    assert env["TZ"] == "UTC"
    assert not {key for key in env if key.endswith(("_KEY", "_TOKEN", "_PROXY", "_SOCK"))}
    assert "HTTPS_PROXY" not in env
    assert not any(value in env.values() for value in planted)


def test_an_extra_variable_with_a_secret_name_is_refused() -> None:
    with pytest.raises(IsolationError) as refused:
        build_env(
            {"PATH": "/bin"},
            root=Path("/tmp/attempt-y"),
            extra={"OPENAI_API_KEY": fake_secret("OPENAI_API_KEY")},
        )

    assert refused.value.code == "ERR_ENV_FORBIDDEN"


def test_no_planted_secret_reaches_the_arm(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    secrets = {
        "ANTHROPIC_API_KEY": fake_secret("ANTHROPIC_API_KEY"),
        "OPENAI_API_KEY": fake_secret("OPENAI_API_KEY"),
        "GITHUB_TOKEN": fake_secret("GITHUB_TOKEN"),
        "AWS_SECRET_ACCESS_KEY": fake_secret("AWS_SECRET_ACCESS_KEY"),
        "HTTPS_PROXY": "http://" + fake_secret("PROXY_USER") + "@proxy.example.com:8080",
    }
    for name, value in secrets.items():
        monkeypatch.setenv(name, value)
    code = "import json, os, sys; sys.stdout.write(json.dumps(dict(os.environ)))"

    with isolated_attempt(tmp_path / "base") as folders:
        env = build_env(dict(os.environ), root=folders.root, extra={})
        result = run_bounded(
            python_arm(code),
            cwd=folders.work,
            env=env,
            deadline_s=20,
            grace_s=0.5,
            output_limit=1 << 20,
            log_dir=folders.log,
            stdin_text=None,
        )
        seen = (folders.log / "stdout").read_text(encoding="utf-8")

    assert result.exit_code == 0
    arm_env = json.loads(seen)
    for value in secrets.values():
        assert value not in seen
    assert arm_env["HOME"].startswith(str(folders.root))
    assert arm_env["TMPDIR"].startswith(str(folders.root))
    assert arm_env["APP_HOME"].startswith(str(folders.root))


def test_a_normal_exit_keeps_its_exit_code(tmp_path: Path) -> None:
    result = run(python_arm("import sys; sys.exit(3)"), tmp_path / "log")

    assert result.exit_code == 3
    assert result.timed_out is False


def test_a_deadline_kills_the_whole_group_including_a_child_that_ignores_sigterm(
    tmp_path: Path,
) -> None:
    pid_file = tmp_path / "child.pid"
    code = (
        "import signal, subprocess, sys, time\n"
        "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
        "child = subprocess.Popen([sys.executable, '-c', "
        "'import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)'])\n"
        f"open({str(pid_file)!r}, 'w').write(str(child.pid))\n"
        "time.sleep(60)\n"
    )
    started = time.monotonic()

    result = run(python_arm(code), tmp_path / "log", deadline=1.0)

    assert result.timed_out is True
    assert time.monotonic() - started < 15
    child_pid = int(pid_file.read_text(encoding="utf-8"))
    assert wait_gone(child_pid), "the child that ignored SIGTERM must be killed with the group"


def test_an_arm_that_writes_100_megabytes_is_stopped_at_the_limit(tmp_path: Path) -> None:
    code = (
        "import sys\nchunk = b'x' * (1 << 20)\n"
        "for _ in range(100):\n    sys.stdout.buffer.write(chunk)\n"
    )
    limit = 1 << 20

    result = run(python_arm(code), tmp_path / "log", limit=limit)

    assert result.output_exceeded is True
    assert (tmp_path / "log" / "stdout").stat().st_size <= limit


def test_leftover_children_are_stopped_after_a_normal_exit(tmp_path: Path) -> None:
    pid_file = tmp_path / "left.pid"
    code = (
        "import subprocess, sys\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        f"open({str(pid_file)!r}, 'w').write(str(child.pid))\n"
    )

    result = run(python_arm(code), tmp_path / "log")

    assert result.exit_code == 0
    assert result.leftovers is True
    assert wait_gone(int(pid_file.read_text(encoding="utf-8")))


def test_greek_input_and_output_arrive_unchanged(tmp_path: Path) -> None:
    text = "Η συνάρτηση `total` επιστρέφει 0· διόρθωσέ την — και μετά «ok».\n"

    run(
        python_arm("import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())"),
        tmp_path / "log",
        stdin=text,
    )

    assert (tmp_path / "log" / "stdout").read_bytes().decode("utf-8") == text


def test_a_stdin_the_arm_never_reads_does_not_hang_past_the_deadline(tmp_path: Path) -> None:
    started = time.monotonic()

    result = run(
        python_arm("import time; time.sleep(60)"),
        tmp_path / "log",
        deadline=1.0,
        stdin="y" * (4 << 20),
    )

    assert result.timed_out is True
    assert time.monotonic() - started < 15


def test_a_write_outside_the_attempt_is_detected(tmp_path: Path) -> None:
    watched = tmp_path / "watched"
    watched.mkdir()
    (watched / "keep.txt").write_text("before\n", encoding="utf-8")
    with isolated_attempt(tmp_path / "base") as folders:
        before = snapshot([watched])
        target = watched / "planted.txt"
        run(python_arm(f"open({str(target)!r}, 'w').write('outside')"), folders.log)
        after = snapshot([watched])

        found = changed_outside(before, after, folders.root)

    assert found == [str(target)]


def test_a_changed_existing_file_outside_is_detected(tmp_path: Path) -> None:
    watched = tmp_path / "watched"
    watched.mkdir()
    target = watched / "keep.txt"
    target.write_text("before\n", encoding="utf-8")
    with isolated_attempt(tmp_path / "base") as folders:
        before = snapshot([watched])
        run(python_arm(f"open({str(target)!r}, 'a').write('more')"), folders.log)
        after = snapshot([watched])

        assert changed_outside(before, after, folders.root) == [str(target)]


def test_writes_inside_the_attempt_folder_are_not_outside_writes(tmp_path: Path) -> None:
    watched = tmp_path / "watched"
    watched.mkdir()
    with isolated_attempt(tmp_path / "base") as folders:
        before = snapshot([watched])
        inside = folders.home / "note.txt"
        run(python_arm(f"open({str(inside)!r}, 'w').write('mine')"), folders.log)
        after = snapshot([watched])

        assert changed_outside(before, after, folders.root) == []


def test_the_attempt_folder_is_removed_even_when_the_run_fails(tmp_path: Path) -> None:
    base = tmp_path / "base"
    kept: list[Path] = []
    with pytest.raises(RuntimeError), isolated_attempt(base) as folders:
        kept.append(folders.root)
        (folders.home / "locked").mkdir()
        (folders.home / "locked" / "f.txt").write_text("x", encoding="utf-8")
        (folders.home / "locked").chmod(0o500)
        raise RuntimeError("the attempt failed")

    assert not kept[0].exists()


def test_a_read_only_folder_left_by_the_arm_is_still_removed(tmp_path: Path) -> None:
    with isolated_attempt(tmp_path / "base") as folders:
        (folders.work / "dir").mkdir()
        (folders.work / "dir" / "f.txt").write_text("x", encoding="utf-8")
        (folders.work / "dir").chmod(0o000)
        kept = folders.root

    assert not kept.exists()


def test_an_arm_that_floods_and_then_hangs_is_stopped_at_the_limit_not_at_the_deadline(
    tmp_path: Path,
) -> None:
    code = (
        "import sys, time\n"
        "sys.stdout.buffer.write(b'x' * (1 << 20) * 4)\n"
        "sys.stdout.flush()\n"
        "time.sleep(60)\n"
    )
    started = time.monotonic()

    result = run(python_arm(code), tmp_path / "log", deadline=30, limit=1 << 20)

    assert result.output_exceeded is True
    assert time.monotonic() - started < 15, "the limit must stop the arm before the deadline"
