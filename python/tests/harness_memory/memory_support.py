"""Helpers for the memory tests: one real kernel for all tests of a process, a fresh vault for each
one, and notes as a person would write them."""

from __future__ import annotations

import itertools
import json
import os
import subprocess
import sys
import textwrap
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from harness_memory.vault import Claim, Index, Vault
from harness_memory.vault.forget import Forgetter
from harness_protocol.client import JsonObject, KernelClient
from harness_protocol.client.methods import METHODS
from tests.harness_protocol.client_support import (
    CASE_FILE,
    kill_kernel,
    make_home,
    remove_homes,
    sealed_kernel,
    start_kernel,
)

PROJECT = "proj-alpha"
POWER = "sys/class/power_supply/BAT0"
CALM = {
    "proc/meminfo": "MemTotal: 16777216 kB\nMemAvailable: 12000000 kB\n",
    "proc/loadavg": "0.05 0.05 0.01 1/500 12345\n",
    f"{POWER}/type": "Battery\n",
    f"{POWER}/status": "Charging\n",
    f"{POWER}/capacity": "90\n",
}
HOUR = "2026-12-01T10:00:00.000Z"
# How long a test waits for a program to end. Only a test that fails waits so long: other full
# checks can make this computer many times slower.
PATIENCE_S = 600
_numbers = itertools.count(1)


# stands in: the usual time limit, because a debug kernel needs seconds to open its vault, and many
# times that on a busy computer.
class Patient(KernelClient):
    """The real client, and it waits longer for an answer."""

    def call(
        self,
        method: str,
        params: JsonObject | None = None,
        *,
        deadline_ms: int | None = None,
        resolve_large_answer_project: str | None = None,
    ) -> Any:
        if deadline_ms is None:
            # Some methods have more time than that already: the judge of a change has hours.
            deadline_ms = max(PATIENCE_S * 1000, METHODS[method].deadline_ms)
        return super().call(
            method,
            params,
            deadline_ms=deadline_ms,
            resolve_large_answer_project=resolve_large_answer_project,
        )


def _start(home: Path, sealed: bool) -> subprocess.Popen[bytes]:
    """A kernel on a computer that has nothing else to do. What it sees of the computer stands in
    files beside the home, in the form of Linux, so that a test can change it."""
    machine = home.with_name("machine")
    if not machine.exists():
        for name, text in CALM.items():
            (machine / name).parent.mkdir(parents=True, exist_ok=True)
            (machine / name).write_text(text)
    os.environ["HARNESS_SENSORS"] = str(machine)
    try:
        return start_kernel(home, program=sealed_kernel() if sealed else None)
    finally:
        del os.environ["HARNESS_SENSORS"]


@dataclass
class Lab:
    """A home with a running kernel, and what the tests use of it."""

    home: Path
    system: KernelClient
    owner: KernelClient
    kernel: subprocess.Popen[bytes]
    is_sealed: bool = False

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
        self.kernel = _start(self.home, self.is_sealed)

    def battery(self, percent: int) -> None:
        """The computer runs on its battery from now on. The kernel looks at the computer at most
        once in a second, so this waits until it has seen it."""
        power = self.home.with_name("machine") / POWER
        (power / "capacity").write_text(f"{percent}\n")
        (power / "status").write_text("Discharging\n")
        until = time.monotonic() + PATIENCE_S
        while self._status()["machine"]["battery_percent"] != percent:
            assert time.monotonic() < until, "the kernel never saw the battery"
            time.sleep(0.05)

    def is_busy(self, busy: bool) -> None:
        """Other programs keep the whole computer busy from now on, or not any more. Waits until
        the kernel has seen it."""
        text = "900.00 900.00 900.00 9/500 12345\n" if busy else CALM["proc/loadavg"]
        (self.home.with_name("machine") / "proc/loadavg").write_text(text)
        until = time.monotonic() + PATIENCE_S
        while ("load" in self._status()["machine"]["background_waits_for"]) != busy:
            assert time.monotonic() < until, "the kernel never saw the load"
            time.sleep(0.05)

    def automatic(self, on: bool = True) -> None:
        """The owner turns automatic changes on or off, which needs a sealed Ring 0."""
        assert self.is_sealed, "ask for the lab with sealed=True"
        wish: JsonObject = {"evolution_enabled": True, "growth_enabled": True}
        self.owner.call("guards.set_killswitch", wish)
        self.owner.call("guards.set_autopromote", {"enabled": on})

    def _status(self) -> Any:
        return self.system.call("kernel.resource_status", {})

    def begins(self) -> str:
        """A person asks for something, and waits for it."""
        contract = json.loads(CASE_FILE.read_text())["contract_template"]
        session = self.session(project=contract["project"]["project_id"])
        run_id = f"run-of-a-person-{next(_numbers)}"
        contract |= {"run_id": run_id, "session_id": session}
        self.owner.call("run.submit", {"command_id": f"cmd-{run_id}", "contract": contract})
        return run_id

    def ends(self, run_id: str) -> None:
        self.owner.call("run.cancel", {"command_id": f"end-{run_id}", "run_id": run_id})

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


def a_lab(sealed: bool = False) -> Iterator[Lab]:
    """With the kernel of this checkout, which has a gate and a kit, or with one whose Ring 0 is
    sealed in a small checkout of its own, which has neither."""
    home = make_home()
    running = [_start(home, sealed)]
    try:
        with (
            Patient.connect(home, "system") as system,
            Patient.connect(home, "owner") as owner,
        ):
            made = Lab(home, system, owner, running[0], sealed)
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
