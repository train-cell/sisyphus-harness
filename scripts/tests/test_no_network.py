"""`scripts/no-network.sh`: a green run behind it means something only when the wall holds."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
from harness_dev import network_probe

SCRIPTS = Path(__file__).resolve().parents[1]
PROBE = [sys.executable, "-I", str(SCRIPTS / "harness_dev" / "network_probe.py")]

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="only macOS has this wall")


def behind_the_wall(*command: str) -> subprocess.CompletedProcess[str]:
    program = str(SCRIPTS / "no-network.sh")
    return subprocess.run([program, *command], capture_output=True, text=True, check=False)


def test_the_command_runs_without_a_network_and_its_end_is_passed_on() -> None:
    done = behind_the_wall(*PROBE)
    said = "every way out is refused; loopback and Unix sockets work\n"
    # Once from the check before the command, once from the command itself.
    assert (done.returncode, done.stdout, done.stderr) == (0, said, said)
    assert behind_the_wall("/bin/sh", "-c", "exit 7").returncode == 7


def test_programs_with_special_rights_and_a_wall_of_a_test_still_work() -> None:
    own = "(version 1)(allow default)(deny network*)"
    done = behind_the_wall("/bin/sh", "-c", 'ps -p $$ && sandbox-exec -p "$0" /bin/echo in', own)
    assert done.returncode == 0, done.stderr
    assert done.stdout.endswith("in\n")


def test_inside_another_sandbox_nothing_runs() -> None:
    outer = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)"]
    command = [*outer, str(SCRIPTS / "no-network.sh"), "/bin/echo", "ran"]
    done = subprocess.run(command, capture_output=True, text=True, check=False)
    assert (done.returncode, done.stdout) == (6, "")


def test_no_command_is_an_error_of_use() -> None:
    assert behind_the_wall().returncode == 2


def test_the_probe_finds_a_way_that_is_open(capsys: pytest.CaptureFixture[str]) -> None:
    # Loopback stands in for the world: it is open here, so nothing leaves the machine.
    assert network_probe.main(["127.0.0.1", "::1", "localhost"]) == 1
    said = capsys.readouterr().out
    for way in ("TCP over IPv4: not refused", "TCP over IPv6: not refused", "UDP: went through"):
        assert way in said
    assert "a child process: not refused" in said
    assert "a name was looked up" in said
    assert "loopback does not work" not in said
