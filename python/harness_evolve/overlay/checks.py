"""The checks of a new version, in a folder of its own, before any file of the person changes.

The folder has a repository of its own, which only reads the objects of the checkout. So the release
brings its own libraries and its own build, and nothing that its scripts write comes into the
folders that the person works with.
"""

from __future__ import annotations

import json
import os
import secrets
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

from harness_eval.arena.bounded import run_bounded
from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import write_atomically
from harness_eval.arena.leftovers import find_marked, stop_recorded
from harness_eval.arena.processes import Identity, process_table
from harness_eval.core.tree import lay

from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import quiet

UPDATES: Final = "updates"
TREE, HOME, PROGRAM, LOGS = "tree", "home", "program.json", "logs"
_BUILT: Final = ".cache/target"
_HOUR: Final = 3600.0
# What a program of the release says, and how long each step may take. The whole check is the one of
# the project; the demo is a whole task with the kernel, from the first word to the receipt.
STEPS: Final[tuple[tuple[str, tuple[str, ...], float], ...]] = (
    ("setup", ("/bin/bash", "scripts/setup.sh"), _HOUR),
    ("check", ("/bin/bash", "scripts/check.sh", "--full"), 8 * _HOUR),
    ("demo", (".venv/bin/node", "packages/cli/src/bin.ts", "demo", "--json"), _HOUR / 2),
)
_MOST_OUTPUT: Final = 64 << 20
_GRACE_S: Final = 20.0
_LAST_LINES: Final = 5
# What the tools need to know of this computer. Everything else, such as a key or the home of the
# harness, is none of their business.
_KNOWN: Final = frozenset(
    [
        "PATH",
        "HOME",
        "USER",
        "LOGNAME",
        "SHELL",
        "LANG",
        "TERM",
        "TMPDIR",
        "RUSTUP_HOME",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "NODE_EXTRA_CA_CERTS",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "no_proxy",
    ]
)


@dataclass(frozen=True, slots=True)
class Trial:
    """The folder of one update."""

    folder: Path

    @classmethod
    def new(cls, app_home: Path) -> Trial:
        name = f"{datetime.now(UTC):%Y%m%dT%H%M%SZ}-{secrets.token_hex(4)}"
        place = app_home / UPDATES / name
        place.mkdir(mode=0o700, parents=True)
        return cls(place)

    @property
    def name(self) -> str:
        return self.folder.name

    @property
    def tree(self) -> Path:
        return self.folder / TREE

    def lay(self, checkout: Path, commit: str) -> None:
        git = quiet(checkout)
        lay(git, git.entries(commit), self.tree)
        own = quiet(self.tree)
        letters = "sha1" if len(commit) == 40 else "sha256"
        own.ask("init", "-q", "-b", "main", f"--object-format={letters}")
        borrowed = self.tree / ".git/objects/info/alternates"
        borrowed.write_bytes(os.fsencode(git.objects()) + b"\n")
        own.ask("update-ref", "HEAD", commit)
        own.ask("read-tree", commit)

    def check(self, tells: Callable[[str], None]) -> None:
        """Raises with the names of what failed. The folder stays then, for the person to look."""
        for name, words, limit_s in STEPS:
            tells(name)
            if not self._runs(name, words, limit_s):
                raise Refused("ERR_UPDATE_RED", name, str(self.folder), *self._failed(name))

    def _runs(self, name: str, words: tuple[str, ...], limit_s: float) -> bool:
        logs = self.folder / LOGS / name
        logs.mkdir(parents=True)
        mark = f"update-{secrets.token_hex(16)}"

        def begun(program: Identity) -> None:
            told = {"mark": mark, **asdict(program)}
            write_atomically(self.folder / PROGRAM, json.dumps(told) + "\n")

        try:
            done = run_bounded(
                [str(self.tree / words[0]) if words[0].startswith(".") else words[0], *words[1:]],
                cwd=self.tree,
                env=self._environment(mark),
                deadline_s=limit_s,
                grace_s=_GRACE_S,
                output_limit=_MOST_OUTPUT,
                copy_dir=logs,
                stdin_text=None,
                mark=mark,
                on_start=begun,
            )
        except ArenaError as problem:
            (logs / "stderr").write_text(f"{problem.message}\n", encoding="utf-8")
            return False
        (self.folder / PROGRAM).unlink(missing_ok=True)
        return done.exit_code == 0 and not (done.timed_out or done.output_exceeded or done.disk_low)

    def _environment(self, mark: str) -> Mapping[str, str]:
        kept = {name: value for name, value in os.environ.items() if name in _KNOWN}
        kept |= {name: value for name, value in os.environ.items() if name.startswith("LC_")}
        home = self.folder / HOME
        home.mkdir(mode=0o700, exist_ok=True)
        return {
            **kept,
            "APP_HOME": str(home),
            "HARNESS_KERNEL_BIN": str(self.tree / _BUILT / "debug/harness-kernel"),
            "HARNESS_UPDATE": mark,
            "NO_COLOR": "1",
        }

    def _failed(self, name: str) -> list[str]:
        """The steps and the tests by name, as the report of the check has them, or its last words
        when it did not come so far."""
        if name == "check":
            try:
                text = (self.tree / ".cache/check/last-full.json").read_text(encoding="utf-8")
                told = json.loads(text)
                steps = [at for at, one in told["steps"].items() if one["status"] == "failed"]
                tests = [at for at, state in told["tests"].items() if state == "failed"]
                if steps or tests:
                    return [*steps, *tests]
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                pass  # intentionally ignored: then its last words are all that there is
        said = [
            line.strip()
            for stream in ("stdout", "stderr")
            for line in _lines_of(self.folder / LOGS / name / stream)
        ]
        return [line for line in said if line][-_LAST_LINES:]

    def remove(self) -> None:
        remove_tree(self.folder)


def _lines_of(place: Path) -> list[str]:
    try:
        with place.open("rb") as file:
            file.seek(max(0, place.stat().st_size - 8192))
            return file.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return []  # intentionally ignored: it has said nothing there


def clear(app_home: Path) -> None:
    """What an earlier update has left: programs that still work when it was killed, and folders.
    Only for who holds the lock."""
    place = app_home / UPDATES
    for folder in sorted(place.iterdir()) if place.is_dir() else []:
        _end_program(folder)
        remove_tree(folder)


def _end_program(folder: Path) -> None:
    """Ends the step that was at work when the update was killed. Only what is proven to be ours: it
    has the recorded number and beginning, or the random name of the step in its environment. When
    anybody else stands in the folder, such as the person who looks at it, it stays."""
    try:
        told = json.loads((folder / PROGRAM).read_text(encoding="utf-8"))
        step = Identity(told["group"], told["started"], told["boot"])
        stop_recorded([step], str(told["mark"]), _GRACE_S)
    except (OSError, ValueError, KeyError, TypeError):
        pass  # intentionally ignored: no step was at work, and the next look finds what is there
    there = find_marked(process_table(), folder.name)
    if left := [str(one.pid) for one in (*there.ours, *there.suspected)]:
        raise Refused("ERR_RECONCILE_LEFT", str(folder), *left)
