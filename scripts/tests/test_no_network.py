"""`scripts/no-network.sh`: a green run behind it means something only when the wall holds."""

from __future__ import annotations

import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1]
PROBE = [sys.executable, "-I", str(SCRIPTS / "harness_dev" / "network_probe.py")]

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="only macOS has this wall")


def behind_the_wall(*command: str, scripts: Path = SCRIPTS) -> subprocess.CompletedProcess[str]:
    program = str(scripts / "no-network.sh")
    return subprocess.run([program, *command], capture_output=True, text=True, check=False)


def test_the_command_runs_without_a_network_and_its_end_is_passed_on() -> None:
    done = behind_the_wall(*PROBE)
    said = "every way out is refused; loopback and Unix sockets work\n"
    # Once from the check before the command, once from the command itself.
    assert (done.returncode, done.stdout, done.stderr) == (0, said, said)
    assert behind_the_wall("/bin/sh", "-c", "exit 7").returncode == 7


def test_the_command_can_see_that_it_runs_behind_the_wall() -> None:
    """The check gives such a run a report of its own, and the gates ask for it."""
    assert behind_the_wall("/bin/sh", "-c", 'echo "$HARNESS_NO_NETWORK"').stdout == "1\n"


@pytest.mark.parametrize(
    ("rule", "way"),
    [
        ("mDNSResponder", "names over the socket of the system: went through"),
        ("com.apple.dnssd.service", "names over the Mach service: went through"),
    ],
)
def test_a_wall_that_lets_a_name_lookup_through_runs_nothing(
    tmp_path: Path, rule: str, way: str
) -> None:
    """The probe only knocks at the service that looks names up. It asks for no name."""
    copy = tmp_path / "scripts"
    (copy / "harness_dev").mkdir(parents=True)
    shutil.copy(SCRIPTS / "harness_dev/network_probe.py", copy / "harness_dev")
    lines = (SCRIPTS / "no-network.sh").read_text(encoding="utf-8").splitlines(keepends=True)
    left = [line for line in lines if not (line.startswith("(deny ") and rule in line)]
    assert len(left) == len(lines) - 1
    shutil.copy(SCRIPTS / "no-network.sh", copy)
    (copy / "no-network.sh").write_text("".join(left), encoding="utf-8")
    done = behind_the_wall("/bin/echo", "ran", scripts=copy)
    assert (done.returncode, done.stdout) == (6, "")
    assert done.stderr.splitlines()[0] == way


def test_programs_with_special_rights_and_a_wall_of_a_test_still_work() -> None:
    own = "(version 1)(allow default)(deny network*)"
    done = behind_the_wall(
        "/bin/sh", "-c", 'ps -p $$ && top -l 1 -n 1 >&2 && sandbox-exec -p "$0" /bin/echo in', own
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.endswith("in\n")


def test_five_programs_are_outside_and_no_other_one() -> None:
    """`curl` or `ssh` in that list would be a way out that no other test here tries."""
    script = (SCRIPTS / "no-network.sh").read_text(encoding="utf-8")
    rules = re.findall(
        r"^\(allow process-exec\* \(with no-sandbox\) (.*?)\)'?$", script, re.MULTILINE
    )
    names = ["/bin/ps", "/usr/bin/top", "/usr/bin/sandbox-exec", "/usr/libexec/sshd-auth"]
    chromium = '(subpath (param "BROWSERS")) (regex #"/chrome-headless-shell$")'
    assert rules == [" ".join(f'(literal "{name}")' for name in names), f"(require-all {chromium})"]
    assert script.count("no-sandbox") == len(rules)


LOGIN = """
top="$1"; shift
/usr/sbin/sshd -D -e -f "$top/settings" 2> "$top/log" &
server=$!
for _ in $(seq 200); do grep -q "Server listening" "$top/log" && break; sleep 0.1; done
ssh -F /dev/null -i "$top/key" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes \
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
  -p "$(cat "$top/port")" 127.0.0.1 "$@"
code=$?
kill "$server"
exit "$code"
"""


def test_a_command_that_comes_in_over_ssh_has_no_network_either(tmp_path: Path) -> None:
    """The helper of `sshd` that looks at a key is outside of the wall, and nothing else of it."""
    for name in ("host", "key"):
        make = ["/usr/bin/ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "", "-f"]
        subprocess.run([*make, str(tmp_path / name)], check=True)
    (tmp_path / "empty").mkdir()
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    (tmp_path / "port").write_text(str(port), encoding="utf-8")
    settings = [
        f"Port {port}",
        "ListenAddress 127.0.0.1",
        f"HostKey {tmp_path}/host",
        f"AuthorizedKeysFile {tmp_path}/key.pub",
        *("PidFile none", "StrictModes no", "UsePAM no", "PasswordAuthentication no"),
        *("PermitUserRC no", "AllowTcpForwarding no", f"SetEnv ZDOTDIR={tmp_path}/empty"),
    ]
    (tmp_path / "settings").write_text("\n".join(settings) + "\n", encoding="utf-8")
    done = behind_the_wall("/bin/bash", "-c", LOGIN, "login", str(tmp_path), shlex.join(PROBE))
    said = "every way out is refused; loopback and Unix sockets work\n"
    log = (tmp_path / "log").read_text(encoding="utf-8")
    assert (done.returncode, done.stdout) == (0, said), done.stderr + log


def test_inside_another_sandbox_nothing_runs() -> None:
    outer = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)"]
    command = [*outer, str(SCRIPTS / "no-network.sh"), "/bin/echo", "ran"]
    done = subprocess.run(command, capture_output=True, text=True, check=False)
    assert (done.returncode, done.stdout) == (6, "")


def test_the_wall_of_the_demo_has_no_hole_either(tmp_path: Path) -> None:
    """The probe takes the place of the demo. This wall refuses Unix sockets too."""
    node = tmp_path / "node"
    probe = " ".join(f"'{part}'" for part in PROBE)
    node.write_text(f'#!/bin/sh\n[ "$1" = -e ] && exit 0\nexec {probe}\n', encoding="utf-8")
    node.chmod(0o755)
    done = subprocess.run(
        ["bash", str(SCRIPTS / "demo.sh"), "--blocked-network"],
        env={**os.environ, "NODE": str(node)},
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.stdout.startswith("Unix sockets do not work: "), done.stdout + done.stderr
    assert len(done.stdout.splitlines()) == 1


def test_no_command_is_an_error_of_use() -> None:
    assert behind_the_wall().returncode == 2


def test_the_probe_finds_a_way_that_is_open() -> None:
    # Loopback stands in for the world: it is open here, so nothing leaves the machine. A profile
    # that allows everything makes an open place for the probe, also when this runs behind the wall.
    place = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)"]
    done = subprocess.run(
        [*place, *PROBE, "127.0.0.1", "::1"], capture_output=True, text=True, check=False
    )
    assert done.returncode == 1, done.stderr
    said = done.stdout
    for way in ("TCP over IPv4: not refused", "TCP over IPv6: not refused", "UDP: went through"):
        assert way in said
    assert "a child process: not refused" in said
    assert "names over the socket of the system: went through" in said
    assert "names over the Mach service: went through" in said
    assert "loopback does not work" not in said
