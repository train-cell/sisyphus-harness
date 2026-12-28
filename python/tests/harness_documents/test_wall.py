"""The program that reads a document cannot do more than read it."""

from __future__ import annotations

import socket
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
from harness_documents import wall
from harness_documents.errors import DocumentFailure
from tests.harness_documents.office import asked, docx, paragraph, run

TRIES = """
import json, os, socket, subprocess, sys
def may(what):
    try:
        what()
        return True
    except (OSError, subprocess.SubprocessError):
        return False
home, free, out, port = sys.argv[1:5]
print(json.dumps({
    "home": may(lambda: open(home).read()),
    "free": may(lambda: open(free).read()),
    "writes": may(lambda: open(out, "w").write("x")),
    "writes_in_home": may(lambda: open(home, "a").write("x")),
    "starts": may(lambda: subprocess.run(["/usr/bin/true"], check=True)),
    "calls": may(lambda: socket.create_connection(("127.0.0.1", int(port)), 5).close()),
}))
"""


def behind(home: Path, *words: str) -> str:
    command = [*wall.wall(home), sys.executable, "-I", "-B", "-c", textwrap.dedent(TRIES), *words]
    done = subprocess.run(command, capture_output=True, text=True, timeout=60, check=False)
    assert done.returncode == 0, done.stderr
    return done.stdout


def test_it_reads_no_file_of_the_person_writes_none_starts_nothing_and_calls_nobody(
    tmp_path: Path,
) -> None:
    home, free = tmp_path.resolve() / 'a "home" (1)', tmp_path.resolve() / "free"
    home.mkdir()
    free.mkdir()
    secret, plain, out = home / "secret", free / "plain", free / "out"
    secret.write_text("s", encoding="utf-8")
    plain.write_text("p", encoding="utf-8")
    with socket.create_server(("127.0.0.1", 0)) as server:
        port = str(server.getsockname()[1])
        said = behind(home, str(secret), str(plain), str(out), port)
        # The same call works from here, so it is the wall that stops it.
        socket.create_connection(("127.0.0.1", int(port)), timeout=5).close()
    closed = ("home", "writes", "writes_in_home", "starts", "calls")
    expected = ", ".join([f'"{name}": false' for name in closed[:1]] + ['"free": true'])
    assert said.startswith(f"{{{expected}, ")
    assert said.count("false") == len(closed)
    assert secret.read_text(encoding="utf-8") == "s"
    assert not out.exists()


def test_the_whole_program_works_behind_it() -> None:
    answer = asked(docx(paragraph(run("Γεια σου κόσμε"))))
    assert answer == {"ok": True, "text": "Γεια σου κόσμε\n", "notes": []}


def test_without_a_wall_no_document_is_opened(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(wall, "SANDBOX_EXEC", Path("/nowhere/sandbox-exec"))
    monkeypatch.setattr(wall, "BWRAP_IN", "/nowhere")
    with pytest.raises(DocumentFailure) as found:
        wall.wall(Path("/srv/somebody"))
    assert found.value.code == "ERR_DOCUMENT_NO_WALL"


def test_on_linux_the_home_is_empty_and_only_the_program_itself_is_laid_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr("shutil.which", lambda *_, **__: "/usr/bin/bwrap")
    words = list(wall.wall(Path("/srv/somebody")))
    assert words[0] == "/usr/bin/bwrap"
    assert "--unshare-all" in words
    empty = words.index("--tmpfs")
    assert words[empty + 1] == "/srv/somebody"
    back = [words[at + 1] for at, word in enumerate(words) if word == "--ro-bind" and at > empty]
    assert back == [str(place) for place in wall.own_places()]
