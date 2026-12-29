"""What an installation never does: talk to another computer, publish, or touch what is not its own
(plan section 16.6, section 19.5, card M8.1).

`sandbox-exec` of macOS stands between the program and the network here: the kernel of the system
refuses the call, whoever makes it and however it is written."""

from __future__ import annotations

import ast
import subprocess
import sys
from pathlib import Path

import pytest
from conftest_archive import build_archive
from contents import PACKAGING, ROOT, program_schema
from installed import INSTALLER, LIFECYCLE, Life, old_ledger

NOW = program_schema(ROOT)
# The sockets of a file are no network: the kernel has one in its home.
NO_NETWORK = (
    "(version 1)(allow default)(deny network-outbound (remote ip))(deny network-bind (local ip))"
)


def without_network(life: Life, script: Path, *words: object) -> str:
    command = ["/usr/bin/sandbox-exec", "-p", NO_NETWORK, sys.executable, str(script)]
    done = subprocess.run(
        [*command, *map(str, words)],
        capture_output=True,
        text=True,
        env=life.environment,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    return done.stdout


def test_the_wall_of_this_test_stops_a_call() -> None:
    call = "import socket; socket.create_connection(('127.0.0.1', 9), timeout=5)"
    done = subprocess.run(
        ["/usr/bin/sandbox-exec", "-p", NO_NETWORK, sys.executable, "-c", call],
        capture_output=True,
        text=True,
        check=False,
    )
    assert "PermissionError" in done.stderr


def test_one_life_from_the_install_to_the_uninstall_without_a_network(tmp_path: Path) -> None:
    life = Life.begin(tmp_path)
    profiles = {name: f"# {name} of the person\n" for name in (".zshrc", ".zprofile", ".profile")}
    for name, text in profiles.items():
        (life.person / name).write_text(text, encoding="utf-8")
    old = build_archive(tmp_path / "old", "0.1.0", small=True, schema=NOW - 1)
    new = build_archive(tmp_path / "new", "0.1.1", small=True)
    place = ("--place", life.place)

    without_network(life, INSTALLER, "install", "--archive", old[0], "--sums", old[1], *place)
    old_ledger(life, NOW - 1, "before")
    # The install has chosen nothing for the person, and what the person chooses stays.
    assert not (life.app_home / "config").exists()
    settings = life.app_home / "config" / "of the person.txt"
    settings.parent.mkdir(mode=0o700)
    settings.write_text("my own words\n", encoding="utf-8")
    without_network(life, LIFECYCLE, "upgrade", "--archive", new[0], "--sums", new[1], *place)
    assert life.version() == "0.1.1"
    life.works("after")
    without_network(life, LIFECYCLE, "rollback", *place, "--yes")
    assert life.version() == "0.1.0" and life.sessions() == {"before"}
    told = without_network(life, INSTALLER, "uninstall", *place)
    assert not life.place.exists() and life.sessions() == {"before"}
    assert str(life.app_home) in told
    assert settings.read_text(encoding="utf-8") == "my own words\n"
    # In the home of the person nothing is new and nothing is changed.
    left = {path.name: path.read_text(encoding="utf-8") for path in life.person.iterdir()}
    assert left == profiles


SPEAKS = {"socket", "ssl", "http", "urllib", "ftplib", "smtplib", "xmlrpc", "asyncio", "requests"}
# Names of formats, that nobody opens.
FORMATS = {"https://in-toto.io/Statement/v1", "https://slsa.dev/provenance/v1"}
# Programs that send something away, or that change the computer for everybody.
FORBIDDEN = {"curl", "wget", "gh", "ssh", "scp", "rsync", "npm", "brew", "twine", "sudo"}


@pytest.mark.parametrize("path", sorted(PACKAGING.glob("*.py")), ids=lambda path: path.name)
def test_no_script_of_the_release_calls_another_computer(path: Path) -> None:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        names: list[str] = []
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            names = [node.module or ""]
        assert not {name.split(".")[0] for name in names} & SPEAKS, f"{path.name}:{node.lineno}"  # type: ignore[attr-defined]
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            assert "://" not in node.value or node.value in FORMATS, f"{path.name}:{node.lineno}"
        if isinstance(node, ast.List) and node.elts and isinstance(node.elts[0], ast.Constant):
            assert node.elts[0].value not in FORBIDDEN, f"{path.name}:{node.lineno}"
