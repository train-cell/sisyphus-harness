"""Helpers for the memory tests: one real kernel for all tests of a process, a fresh vault for each
one, and notes as a person would write them."""

from __future__ import annotations

import itertools
import json
import subprocess
import sys
import textwrap
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from harness_memory.vault import Claim, Index, Vault
from harness_memory.vault.forget import Forgetter
from harness_protocol.client import JsonObject, KernelClient
from tests.harness_protocol.client_support import kill_kernel, make_home, remove_homes, start_kernel

PROJECT = "proj-alpha"
HOUR = "2026-12-01T10:00:00.000Z"
# How long a test waits for a program to end. Only a test that fails waits so long: other full
# checks can make this computer many times slower.
PATIENCE_S = 600
_numbers = itertools.count(1)


class Patient(KernelClient):
    """The real client, and it waits longer for an answer. A debug kernel needs seconds to open its
    vault, and many times that on a busy computer."""

    def call(
        self,
        method: str,
        params: JsonObject | None = None,
        *,
        deadline_ms: int | None = None,
        resolve_large_answer_project: str | None = None,
    ) -> Any:
        return super().call(
            method,
            params,
            deadline_ms=PATIENCE_S * 1000 if deadline_ms is None else deadline_ms,
            resolve_large_answer_project=resolve_large_answer_project,
        )


@dataclass
class Lab:
    """A home with a running kernel, and what the tests use of it."""

    home: Path
    system: KernelClient
    owner: KernelClient
    kernel: subprocess.Popen[bytes]

    def __post_init__(self) -> None:
        self.index = Index(self.system, self.owner)
        self.vault = Vault(self.home, self.index)
        self.dropped: list[str] = []
        self.forgetter = Forgetter(self.vault, self.dropped.extend)

    @contextmanager
    def stopped(self) -> Iterator[None]:
        """No kernel runs meanwhile. The clients connect again by themselves."""
        kill_kernel(self.kernel)
        yield
        self.kernel = start_kernel(self.home)

    def again(self) -> Vault:
        """The vault as another process sees it."""
        return Vault(self.home, self.index)

    def file(self, rel_path: str, members: str = "", body: str = "κείμενο", **header: str) -> Path:
        """Writes a note file by hand. `members` are more lines of the header."""
        name = rel_path.rsplit("/", 1)[-1].removesuffix(".md")
        head = {
            "id": f"note-{name}",
            "project": PROJECT,
            "origin": "user",
            "valid_from": HOUR,
            **header,
        }
        lines = "".join(f"{key}: {value}\n" for key, value in head.items() if value)
        path = self.home / "memory" / rel_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f"---\n{lines}{textwrap.dedent(members)}---\n{body}\n", encoding="utf-8")
        return path

    def found(self, query: str, *, for_ai: bool = True, project: str = PROJECT) -> list[str]:
        """The notes that a search shows, by the end of their ID."""
        self.vault.refresh()
        hits = self.index.search(project, query, limit=50, for_ai=for_ai)
        return [hit["note_id"].removeprefix("note-") for hit in hits]

    def yes(self, note_id: str) -> None:
        stored = self.system.call("memory.get_note", {"note_id": note_id})
        self.vault.confirm(note_id, stored["content_sha256"])

    def session(self, surface: str = "tui", project: str = PROJECT, says: str = "καλημέρα") -> str:
        """A conversation, and the first words that a person says in it."""
        name = f"sess-{next(_numbers)}"
        self.system.call(
            "ledger.session_create",
            {
                "session_id": name,
                "surface": surface,
                "mode": "ask",
                "model_profile": "small",
                "project_id": project,
            },
        )
        if says:
            self.system.call(
                "ledger.append_entry",
                {"session_id": name, "turn_index": 0, "role": "user", "body": says},
            )
        return name


def claim(body: str = "Η θύρα του API είναι 4470.", **members: object) -> Claim:
    given = {"project": PROJECT, "layer": "semantic", "title": "Θύρα του API", "body": body}
    return Claim(**{**given, **members})  # type: ignore[arg-type]


def a_lab() -> Iterator[Lab]:
    home = make_home()
    running = [start_kernel(home)]
    try:
        with (
            Patient.connect(home, "system") as system,
            Patient.connect(home, "owner") as owner,
        ):
            made = Lab(home, system, owner, running[0])
            yield made
            running.append(made.kernel)
    finally:
        for kernel in running:
            kill_kernel(kernel)
        remove_homes()


class Program:
    def __init__(self, home: Path, *options: str) -> None:
        self.process = subprocess.Popen(
            [sys.executable, "-m", "harness_memory", "--app-home", str(home), *options],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=Path(__file__).resolve().parents[2],
        )

    def send(self, line: bytes) -> Any:
        assert self.process.stdin is not None and self.process.stdout is not None
        self.process.stdin.write(line + b"\n")
        self.process.stdin.flush()
        return json.loads(self.process.stdout.readline())

    def ask(self, op: str, **members: Any) -> Any:
        answer = self.send(json.dumps({"id": op, "op": op, **members}).encode())
        assert answer["id"] == op
        return answer

    def ok(self, op: str, **members: Any) -> Any:
        answer = self.ask(op, **members)
        assert "ok" in answer, answer
        return answer["ok"]

    def code(self, op: str, **members: Any) -> str:
        return str(self.ask(op, **members)["error"]["code"])

    def end(self) -> tuple[int, str]:
        _, errors = self.process.communicate(timeout=PATIENCE_S)
        return self.process.returncode, errors.decode()


_READER = """
import sqlite3, sys
other = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True, isolation_level=None)
other.execute("BEGIN")
other.execute("SELECT count(*) FROM memory_notes").fetchone()
print("reads", flush=True)
sys.stdin.read()
"""


@contextmanager
def another_reader(home: Path) -> Iterator[None]:
    """Another program that reads the database and does not finish. It is a program of its own: when
    this one closes any file of the database, the system drops the locks that it holds there."""
    command = [sys.executable, "-c", _READER, str(home / "state/ledger.sqlite")]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as reader:
        assert reader.stdout is not None
        assert reader.stdout.readline() == b"reads\n"
        yield


lab = pytest.fixture(a_lab)


@pytest.fixture
def person(lab: Lab) -> Iterator[Program]:
    """The program as it runs when a person sits in front of it."""
    program = Program(lab.home, "--as-owner")
    yield program
    assert program.end() == (0, "")


@pytest.fixture
def program(lab: Lab) -> Iterator[Program]:
    program = Program(lab.home)
    yield program
    assert program.end() == (0, "")
