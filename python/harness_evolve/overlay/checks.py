"""The checks of a new version, in a folder of its own, before any file of the person changes.

The folder has a repository of its own, which only reads the objects of the checkout. So the release
brings its own libraries and its own build, and nothing that its scripts write comes into the
folders that the person works with.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from types import NoneType
from typing import Final

from harness_eval.arena.bounded import run_bounded
from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import write_atomically
from harness_eval.arena.leftovers import find_marked, stop_recorded
from harness_eval.arena.processes import Identity, process_table
from harness_eval.core.tree import lay

from harness_evolve.overlay.paths import is_folder
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import quiet

UPDATES: Final = "updates"
TREE, HOME, PROGRAM, LOGS = "tree", "home", "program.json", "logs"
# How `Trial.new` calls a folder, and `Trial._runs` a step. Both are random names, long enough to
# prove that a program with one of them in its environment is ours (`leftovers.SHORTEST_MARK`).
# `$APP_HOME/updates` can be a link to a larger disk, on which other things stand too, and a note
# can be damaged. So only what has such a name is ours.
_FOLDER: Final = re.compile(r"\d{8}T\d{6}Z-[0-9a-f]{16}")
_MARK: Final = re.compile(r"update-[0-9a-f]{32}")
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
_SETTLES_S: Final = 3.0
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
        name = f"{datetime.now(UTC):%Y%m%dT%H%M%SZ}-{secrets.token_hex(8)}"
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
        try:
            lay(git, git.entries(commit), self.tree)
        except OSError as problem:
            where, why = str(problem.filename or self.folder), problem.strerror or ""
            raise Refused("ERR_OVERLAY_FILE", where, why) from None
        own = quiet(self.tree)
        letters = "sha1" if len(commit) == 40 else "sha256"
        own.ask("init", "-q", "-b", "main", f"--object-format={letters}")
        borrowed = self.tree / ".git/objects/info/alternates"
        borrowed.write_bytes(os.fsencode(git.objects()) + b"\n")
        own.ask("update-ref", "HEAD", commit)
        own.ask("read-tree", commit)

    def check(self, tells: Callable[[str], None]) -> tuple[str, ...]:
        """Raises with the names of what failed. The folder stays then, for the person to look.
        A check may leave a program running that it started. With the home of this update in its
        environment it is ours and is ended, whatever the check has said, also when it was given
        an environment without the name of the step.
        Nothing proves that when nobody can read its environment, so such a one is not ended: its
        number is returned, for the answer to name. Its working folder stands in our folder."""
        try:
            for name, words, limit_s in STEPS:
                tells(name)
                code, why = self._runs(name, words, limit_s)
                if code is not None:
                    raise Refused(code, name, str(self.folder), *why, *self._failed(name))
        finally:
            stop_recorded([], self.name, _GRACE_S)
        return tuple(_left_in(self.name))

    def _runs(
        self, name: str, words: tuple[str, ...], limit_s: float
    ) -> tuple[str | None, tuple[str, ...]]:
        """Why it has failed, as the code of the refusal and what that one names."""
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
            return "ERR_UPDATE_RED", ()
        (self.folder / PROGRAM).unlink(missing_ok=True)
        if done.disk_low:
            return "ERR_UPDATE_RED_DISK", ()
        if done.timed_out:
            return "ERR_UPDATE_RED_TIME", (str(round(limit_s / 60)),)
        if done.output_exceeded:
            return "ERR_UPDATE_RED_OUTPUT", (str(_MOST_OUTPUT >> 20),)
        return None if done.exit_code == 0 else "ERR_UPDATE_RED", ()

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


def left_by_updates(app_home: Path) -> list[Path]:
    """Folders of earlier updates, and nothing else that stands there."""
    place = app_home / UPDATES
    there = sorted(place.iterdir()) if place.is_dir() else []
    return [one for one in there if _FOLDER.fullmatch(one.name) and is_folder(one)]


def clear(app_home: Path, *, only_looks: bool = False) -> None:
    """What an earlier update has left: programs that still work when it was killed, and folders.
    Only for who holds the lock. `only_looks`: nobody has said yes to a new update yet, so what a
    red check has said stays for the person to read."""
    for folder in left_by_updates(app_home):
        if only_looks and (folder / LOGS).is_dir() and not (folder / PROGRAM).exists():
            continue
        _end_program(folder)
        try:
            remove_tree(folder)
        except ArenaError as problem:
            raise Refused("ERR_OVERLAY_FILE", str(folder), problem.message) from None


def recorded(folder: Path) -> tuple[Identity, str] | None:
    """The step that was at work when the update was killed, and its random name. None: there was
    none, or the note is damaged. A wrong name in it could be one that programs of the person have
    in their environment too, so a note without a whole one is not followed."""
    try:
        told = json.loads((folder / PROGRAM).read_text(encoding="utf-8"))
        mark, numbers = told["mark"], (told["group"], told["started"], told["boot"])
    except (OSError, ValueError, KeyError, TypeError):
        return None  # intentionally ignored: the next look finds what is there
    group, started, boot = numbers
    if not isinstance(mark, str) or not _MARK.fullmatch(mark):
        return None
    if type(group) is not int or group <= 1 or type(started) not in (int, NoneType):
        return None
    return Identity(group, started, boot if isinstance(boot, str) else None), mark


def _left_in(name: str) -> list[str]:
    """The numbers of the programs that have to do with the folder of this name. One that was ended
    a moment ago can still stand in the table, so what is there has a few seconds to go."""
    end = time.monotonic() + _SETTLES_S
    while True:
        there = find_marked(process_table(), name)
        left = [str(one.pid) for one in (*there.ours, *there.suspected)]
        if not left or time.monotonic() > end:
            return left
        time.sleep(0.1)


def _end_program(folder: Path) -> None:
    """Ends only what is proven to be ours: it has the recorded number and beginning, or the random
    name of the step in its environment. When anybody else stands in the folder, such as the person
    who looks at it, it stays."""
    if step := recorded(folder):
        stop_recorded([step[0]], step[1], _GRACE_S)
    if left := _left_in(folder.name):
        raise Refused("ERR_RECONCILE_LEFT", str(folder), *left)
