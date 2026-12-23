"""Helpers for the memory tests: one real kernel for all tests of a process, a fresh vault for each
one, and notes as a person would write them."""

from __future__ import annotations

import itertools
import subprocess
import textwrap
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import pytest
from harness_memory.vault import Claim, Index, Vault
from harness_memory.vault.forget import Forgetter
from harness_protocol.client import KernelClient
from tests.harness_protocol.client_support import kill_kernel, make_home, remove_homes, start_kernel

PROJECT = "proj-alpha"
HOUR = "2026-12-01T10:00:00.000Z"
_numbers = itertools.count(1)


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

    def session(self, surface: str = "tui", project: str = PROJECT) -> str:
        """A conversation of a person."""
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
        return name


def claim(body: str = "Η θύρα του API είναι 4470.", **members: object) -> Claim:
    given = {"project": PROJECT, "layer": "semantic", "title": "Θύρα του API", "body": body}
    return Claim(**{**given, **members})  # type: ignore[arg-type]


def a_lab() -> Iterator[Lab]:
    home = make_home()
    running = [start_kernel(home)]
    try:
        with (
            KernelClient.connect(home, "system") as system,
            KernelClient.connect(home, "owner") as owner,
        ):
            made = Lab(home, system, owner, running[0])
            yield made
            running.append(made.kernel)
    finally:
        for kernel in running:
            kill_kernel(kernel)
        remove_homes()


lab = pytest.fixture(a_lab)
