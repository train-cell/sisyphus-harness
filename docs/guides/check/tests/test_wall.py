"""What a guide can do to the computer of whoever runs the check: nothing outside of its own home.

Anybody may propose a change of a guide, and the runner does what stands in it. So each block of
these tests tries something that a block may not do, and the real wall answers.
"""

from __future__ import annotations

import os
import pwd
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest
from doc_check.brand import BRAND
from doc_check.model import Block
from doc_check.runs import run_block
from doc_check.wall import folder_of, person

REPO = Path(__file__).resolve().parents[4]
PROGRAM = ["node", str(REPO / "packages/cli/src/bin.ts")]
OWNER = Path(pwd.getpwuid(os.getuid()).pw_dir)

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="only a Mac has this wall")


def said(body: str, language: str = "bash", arg: str = "") -> list[str]:
    return run_block(Block("docs/a.md", 1, language, body, "run", arg), PROGRAM, None)


def refused(body: str, language: str = "bash", arg: str = "") -> str:
    problems = said(body, language, arg)
    assert len(problems) == 1, (body, problems)
    return problems[0]


def test_a_block_reads_nothing_in_the_home_of_the_person() -> None:
    # Whoever runs this has one of these. A red test reads its names, and nothing else.
    there = [
        name for name in ("Library", ".ssh", ".config", "Documents") if (OWNER / name).is_dir()
    ]
    if not there or Path("/") == OWNER:
        pytest.skip("this account has no home with folders")

    assert "not permitted" in refused(f"ls {OWNER / there[0]} >/dev/null")
    assert "not permitted" in refused(f"ls ~{pwd.getpwuid(os.getuid()).pw_name} >/dev/null")
    script = f"import os; os.listdir({str(OWNER)!r})"
    assert "PermissionError" in refused(script, "python")


def test_the_folder_of_a_tool_is_open_and_not_what_other_programs_keep_beside_it() -> None:
    """In ~/.local lie the tools of many people, and the sign-ins of other programs too."""
    home = person()

    assert folder_of(home / ".nvm/versions/v26/bin/node") == home / ".nvm/versions/v26"
    assert folder_of(home / ".local/bin/uv") == home / ".local/bin"
    assert folder_of(home / "bin/uv") == home / "bin"


def test_a_block_writes_only_into_its_own_home() -> None:
    with tempfile.TemporaryDirectory(dir="/tmp") as folder:
        assert "not permitted" in refused(f"echo x > {folder}/x")
        assert list(Path(folder).iterdir()) == []

    assert said('echo x > "$HOME/x" && echo y > "$TMPDIR/y" && test -s "$HOME/x"') == []


def test_a_block_in_the_checkout_reads_it_and_changes_nothing_there() -> None:
    mark = REPO / "docs" / "a-guide-was-here"

    assert said("test -s brand.toml && head -1 brand.toml >/dev/null", arg="at=checkout") == []
    problem = refused("echo x > docs/a-guide-was-here", arg="at=checkout")

    was_there = mark.exists()
    mark.unlink(missing_ok=True)
    assert not was_there
    assert "not permitted" in problem


def test_a_block_reaches_no_other_computer_also_when_the_check_is_started_by_hand(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The step of the full check has a wall of its own around everything. By hand there is none."""
    monkeypatch.delenv("HARNESS_NO_NETWORK", raising=False)
    # 192.0.2.1 belongs to nobody (RFC 5737). Without a wall this waits, and is refused by nobody.
    ask = "import socket; socket.create_connection(('192.0.2.1', 80), timeout=2)"

    assert "PermissionError" in refused(ask, "python")


def test_a_block_speaks_with_a_server_on_this_computer() -> None:
    """The page and the demo do that, and nothing leaves the computer."""
    with socket.create_server(("127.0.0.1", 0)) as server:
        port = server.getsockname()[1]
        ask = f"import socket; socket.create_connection(('127.0.0.1', {port}), timeout=5).close()"

        assert said(ask, "python") == []


# Whether the service that holds the keychain can be reached. It is asked nothing.
KEYCHAIN = """
from ctypes import CDLL, byref, c_uint
system = CDLL(None)
port = c_uint()
own = c_uint.in_dll(system, "bootstrap_port")
raise SystemExit(system.bootstrap_look_up(own, b"com.apple.SecurityServer", byref(port)) != 0)
"""


def test_no_block_reaches_the_keychain() -> None:
    """Whatever kernel a block finds, and whatever it says about it, no key comes to it or goes."""
    free = subprocess.run([sys.executable, "-c", KEYCHAIN], check=False)

    assert free.returncode == 0
    assert "exit 1" in refused(KEYCHAIN, "python")


def test_the_program_builds_its_own_walls_behind_this_one() -> None:
    """The kernel keeps a command of a run in with the same program of the system."""
    inner = "sandbox-exec -p '(version 1)(allow default)(deny file-write*)' bash -c 'echo x > y'"

    assert "not permitted" in refused(inner)
    assert said(f"{BRAND['command']} flags set tools.recall on") == []
