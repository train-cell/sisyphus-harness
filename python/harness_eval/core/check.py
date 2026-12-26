"""What has to be true of a change of the core before a gate looks at it (plan §10.8, H10).

The base is the last commit of the installation. Every check stands in the answer with its name and,
when it failed, with a reason for a person. A check that cannot be made at all ends the program
without an answer, because that says nothing about the change.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import Entry, blob_id
from harness_eval.core.person import FOLDER, person_in
from harness_eval.core.room import Change, File, Room, Stand, misplaced, split
from harness_eval.core.tests import (
    BROKEN,
    NOT_LOADED,
    PASSED,
    PYTHON,
    SAYS_NO,
    SCRIPT,
    Results,
    language_of,
    names_in,
    plain,
    run_tests,
)
from harness_eval.core.tree import Difference
from harness_eval.core.variants import emptied, mistakes, same

CHECK: Final = "scripts/harness_dev/check.py"
REPORT: Final = ".cache/check/last-partial.json"
STEPS: Final = (
    *("format", "codegen", "licenses", "private-data", "stub-audit", "test-doubles"),
    *("public-plan", "ring0-seal", "frozen-suite"),
    *("lint-python", "types-python", "types-typescript", "prompt-budget"),
)
RUST_STEPS: Final = ("lint-rust", "build-rust")
# They start code that the change can hold. The others only read it.
STARTS_CODE: Final = frozenset({"prompt-budget", *RUST_STEPS})
TEST_STEPS: Final = ("test-rust", "test-typescript", "test-python")
# Of the wrong versions so many have to be noticed. Some small mistakes change nothing at all.
LEAST_NOTICED: Final = 0.8
# How the name of a test begins when it is about something that the code must not do.
_REFUSES: Final = re.compile(r"(?:test_)?(?:refuses|never)(?:_|\b)")
# The tests of a page need a browser and a server.
PAGES: Final = "apps/"
_BROWSER: Final = re.compile(r"apps/.*\.spec\.tsx?")
MOST_NAMED: Final = 5
MOST_LINES: Final = 12
_COLOUR: Final = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_WORD: Final = re.compile(r"[^\W_]")


@dataclass
class Finding:
    checks: list[dict[str, Any]] = field(default_factory=list)
    negative_total: int = 0
    negative_refused: int = 0
    not_judged: int = 0

    def add(self, name: str, wrong: Iterable[str] = (), code: str = "") -> bool:
        # The contract of the receipt has no hyphen in the name of a check, and our steps have some.
        check_id = name.replace("-", "_")
        named = list(wrong)
        more = f" and {len(named) - MOST_NAMED} more" if len(named) > MOST_NAMED else ""
        check: dict[str, Any] = {
            "id": check_id,
            "ok": not named,
            "detail": "; ".join(named[:MOST_NAMED]) + more,
        }
        if named:
            check["code"] = code or f"ERR_CORE_{check_id.upper()}"
        self.checks.append(check)
        return not named


class Clock:
    def __init__(self, limit_s: float) -> None:
        self._end = time.monotonic() + limit_s

    def left(self) -> float:
        return self._end - time.monotonic()


def _is_rust(change: Change) -> bool:
    return any(path.startswith(("crates/", "apps/desktop/")) for path in change)


def run_steps(stand: Stand, names: Iterable[str], limit_s: float, **more: str) -> dict[str, Any]:
    """The check script of the base, which no candidate can change. It says itself which steps a
    change needs."""
    words = [str(stand.wall.tools.python), CHECK, "--root", str(stand.tree)]
    said = stand.run([*words, "--changed", "--only", ",".join(names)], limit_s, **more)
    try:
        report = json.loads((stand.tree / REPORT).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        why = said.problem or said.text.strip()[-300:]
        raise CoreError("ERR_STEPS", f"the check script gave no report: {why}") from None
    if not isinstance(report, dict):
        raise CoreError("ERR_STEPS", "the check script gave no report")
    return report


class Check:
    """One change, and everything that is found out about it."""

    def __init__(self, room: Room, old: Change, new: Change, limit_s: float) -> None:
        self.room = room
        self.old = old
        whole: Change = {**dict.fromkeys(old), **new}
        # A version can hold files that stay as they are.
        self.change: Change = {
            path: file for path, file in whole.items() if path not in old or old[path] != file
        }
        self.code, self.proof = split(self.change)
        self.clock = Clock(limit_s)
        self.found = Finding()

    def run(self) -> Finding:
        """The cheap questions come first. After a no the expensive ones have no sense."""
        steps: list[Callable[[], bool]] = [
            self._base,
            self._parts,
            self._in_place,
            self._static,
            self._new_tests,
            self._wrong_versions,
            self._nothing_lost,
            self._tested_tree,
        ]
        for step in steps:
            if not step():
                break
        return self.found

    # ---- what was sent ----

    def _base(self) -> bool:
        """The files that the change starts from are those of the last commit."""
        base, wrong = self.room.base, []
        for path, file in self.old.items():
            known = base.get(path)
            same = file and known and known == Entry(file.mode, blob_id(file.data, known.blob))
            if not same:
                wrong.append(path)
        wrong += [path for path in self.change if path not in self.old and path in base]
        return self.found.add("base", sorted(wrong), "ERR_CORE_BASE_MOVED")

    def _parts(self) -> bool:
        """A change has code, and tests that came with it."""
        self.new_files = sorted(
            path for path, file in self.proof.items() if file and language_of(path) is not None
        )
        wrong = [] if self.code else ["it changes no code"]
        if not self.new_files:
            wrong.append("no new test comes with it")
        return self.found.add("has_tests", wrong)

    def _in_place(self) -> bool:
        """The steps read every file of it, and none is loaded in the place of another."""
        wrong = misplaced(self.change, self.room.base)
        if not wrong:
            self.candidate = self.room.stand("candidate", self.change, has_history=True)
            hidden = self.candidate.hidden(self.change)
            wrong = [f"git does not name {path}, so no step would read it" for path in hidden]
        return self.found.add("in_place", wrong)

    # ---- the steps that read ----

    def _static(self) -> bool:
        names = [*STEPS, *(RUST_STEPS if _is_rust(self.change) else ())]
        person = person_in(self.candidate.wall.folder)
        try:
            self._steps([name for name in names if name not in STARTS_CODE], person)
        finally:
            # From here on the code of the change works in this folder.
            remove_tree(self.candidate.wall.folder / FOLDER)
        self._steps([name for name in names if name in STARTS_CODE], {})
        return all(check["ok"] for check in self.found.checks)

    def _steps(self, names: list[str], person: dict[str, str]) -> None:
        report = run_steps(self.candidate, names, self.clock.left(), **person)
        log = self.candidate.tree / REPORT
        for name in names:
            step = report["steps"].get(name, {"status": "failed", "note": "it did not run"})
            wrong = [_last_lines(log.with_name(f"{name}.log"), step["note"], self.change)]
            self.found.add(name, wrong if step["status"] == "failed" else ())

    # ---- the new tests ----

    def _new_tests(self) -> bool:
        results = run_tests(
            self.candidate.wall, self.candidate.tree, self.new_files, self.clock.left()
        )
        self.base = self.room.stand("base")
        known = [path for path in self.new_files if path in self.room.base]
        before = run_tests(self.base.wall, self.base.tree, known, self.clock.left())
        self.new = {name for name in results if name not in before}
        wrong = [f"{name}: {how}" for name, how in sorted(results.items()) if how != PASSED]
        if not self.new:
            wrong.append("no test has a new name")
        return self.found.add("new_tests", wrong)

    def _wrong_versions(self) -> bool:
        """The new tests, on each version of the code that is wrong."""
        self.variant = self.room.stand("variant", self.proof)
        in_other_words = self._on(self._same())
        knows = sorted(name for name in self.new if in_other_words.get(name) != PASSED)
        if not self.found.add("asks_the_code", [f"{name} knows it by its text" for name in knows]):
            return False
        old = self._on({})
        hollow, count = self._hollow()
        on_hollow = self._on(hollow) if count else {}
        red = {
            name
            for name in self.new
            if old.get(name) == SAYS_NO
            # It cannot even begin on the old code, because it uses something that is new.
            or (old.get(name, BROKEN) == BROKEN and on_hollow.get(name) == SAYS_NO)
        }
        # In Rust an empty function ends the test, whatever that has asked.
        is_rust = any(path.endswith(".rs") for path in hollow)
        reached = {name for name in self.new if is_rust and on_hollow.get(name) == BROKEN}
        is_red = self.found.add(
            "red_first", () if red or reached else ["every new test passes without the change"]
        )
        noticed = set(red)
        unnoticed = [] if not count or red or reached else ["functions without anything in them"]
        made = tried = 0
        for change, what in self._mistakes():
            made += 1
            said = self._on(change)
            closed = {name.split("::", 1)[0] for name in said if name.endswith(f"::{NOT_LOADED}")}
            if closed.issuperset(self.new_files):
                continue  # Nobody can start this version, so it says nothing about the tests.
            tried += 1
            against = {
                name
                for name in self.new
                if name.split("::", 1)[0] not in closed and said.get(name) != PASSED
            }
            noticed |= against
            if not against:
                unnoticed.append(what)
        if made and not tried:
            unnoticed.append("no wrong version could be started, so nobody knows what they notice")
        is_enough = len(unnoticed) <= tried * (1 - LEAST_NOTICED)
        self.found.add("mistakes_noticed", () if is_enough else unnoticed)
        negative = sorted(name for name in self.new if is_refusal(name))
        self.found.negative_total = len(negative)
        self.found.negative_refused = sum(name in noticed for name in negative)
        idle = [f"{name} passes on every wrong version" for name in negative if name not in noticed]
        return self.found.add("refusals", idle) and is_red and is_enough

    def _on(self, code: Change) -> Results:
        """The new tests on the base with this code, and then the base is there again."""
        self.variant.write(code)
        try:
            return run_tests(
                self.variant.wall, self.variant.tree, self.new_files, self.clock.left()
            )
        finally:
            self.variant.write({path: self.old.get(path) for path in code})

    def _texts(self) -> Iterable[tuple[str, str, File, str]]:
        for path, file in sorted(self.code.items()):
            if file is None:
                continue
            before = self.old.get(path)
            try:
                yield path, before.data.decode() if before else "", file, file.data.decode()
            except UnicodeDecodeError:
                # intentionally ignored: a picture or a program has no lines that could be read
                continue

    def _same(self) -> Change:
        made: dict[str, File | None] = dict(self.code)
        for path, _, file, after in self._texts():
            text = same(path, after)
            if text is not None:
                made[path] = File(text.encode(), file.mode)
        return made

    def _hollow(self) -> tuple[Change, int]:
        made: dict[str, File | None] = dict(self.code)
        count = 0
        for path, before, file, after in self._texts():
            text = emptied(path, before, after)
            if text is not None:
                made[path] = File(text.encode(), file.mode)
                count += 1
        return made, count

    def _mistakes(self) -> Iterable[tuple[Change, str]]:
        for path, before, file, after in self._texts():
            for one in mistakes(path, before, after):
                change = {**self.code, path: File(one.text.encode(), file.mode)}
                yield change, f"{path}:{one.line}: {one.change}"

    # ---- everything that was there before ----

    def _nothing_lost(self) -> bool:
        """The tests of the base, as they were, on the new code. So a changed or removed test helps
        nobody. What does not pass is tried on the base: a test that cannot work behind this wall
        fails there too, and is only counted. What works there is tried on the new code once
        more."""
        kept = self.room.stand("kept", self.code, has_history=True)
        names = [*(RUST_STEPS if _is_rust(self.code) else ()), *TEST_STEPS]
        report = run_steps(kept, names, self.clock.left())
        outcomes: dict[tuple[str, str], set[str]] = {}
        for name, how in report["tests"].items():
            outcomes.setdefault(_bare(name), set()).add(how)
        # One that is left out has not passed. The code can decide that, so the base is asked too.
        passed = {name for name, how in outcomes.items() if how == {"passed"}}
        failed = {file for (file, _), how in outcomes.items() if "failed" in how}
        left_out = {file for file, _ in outcomes.keys() - passed} - failed
        lost = sorted(path for path in failed if language_of(path) is None)
        # A file about which nobody says anything has not passed either.
        silent = {
            path
            for path in self.room.base
            if (language := language_of(path)) is not None
            and report["steps"].get(f"test-{language}", {}).get("status") in ("passed", "failed")
        } - {file for file, _ in outcomes}
        gone = self._gone({plain(name) for name in report["tests"]}, {file for file, _ in outcomes})
        gone_from = {name.split("::", 1)[0] for name in gone}
        open_files = silent | failed.difference(lost) | left_out | gone_from
        before = run_tests(self.base.wall, self.base.tree, open_files, self.clock.left())
        works = {
            name
            for name, how in before.items()
            if how == PASSED and (_bare(name) not in passed or name in gone)
        }
        again = {_bare(name)[0] for name in works}
        now = run_tests(kept.wall, kept.tree, again, self.clock.left())
        lost += sorted(name for name in works if now.get(name, BROKEN) != PASSED)
        self.found.not_judged = sum(_is_no(how) for how in before.values())
        if any(path.startswith(PAGES) for path in self.code):
            # They need a server on the loopback network, which is closed here.
            self.found.not_judged += sum(
                _BROWSER.fullmatch(path) is not None for path in kept.files
            )
        # What the test does on one of them it does on the other too.
        strayed = {*kept.strayed(), *self.base.strayed()}
        lost += [f"a test has changed files: {said}" for said in _named(sorted(strayed))]
        return self.found.add("nothing_lost", lost)

    def _gone(self, ran: set[str], files: set[str]) -> set[str]:
        """The tests that these files have on the base and not any more. Some take their cases out
        of a table of the code, and whoever takes a line out of it takes the test with it."""
        asked = [path for path in files if language_of(path) in (SCRIPT, PYTHON)]
        return names_in(self.base.wall, self.base.tree, asked, self.clock.left()) - ran

    def _tested_tree(self) -> bool:
        """After all of this the files are still the ones that were sent: no step has made or
        changed one that the change does not name."""
        return self.found.add("tested_tree", _named(self.candidate.strayed()))


def _named(strayed: Iterable[Difference]) -> list[str]:
    return [f"{one.path} is {one.fate}" for one in strayed]


def _is_no(how: str) -> bool:
    return how in (SAYS_NO, BROKEN)


def _bare(name: str) -> tuple[str, str]:
    """The file and the name of a test. The script of the checks and `run_tests` do not agree about
    the class of a test in Python and about its numbers."""
    file, test = name.split("::", 1)
    if language_of(file) == PYTHON:
        test = test.split("[", 1)[0].rsplit("::", 1)[-1]
    return file, test


def is_refusal(name: str) -> bool:
    title = name.split("::", 1)[1].rsplit(" > ", 1)[-1]
    return _REFUSES.match(title) is not None


def _last_lines(log: Path, note: str, changed: Iterable[str]) -> str:
    """Which files of the change the step has named, and what it has written at its end, without the
    command, the colours and the frames."""
    try:
        text = _COLOUR.sub("", log.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return note
    lines = [" ".join(line.split()) for line in text.splitlines() if not line.startswith("$ ")]
    last = " | ".join([line for line in lines if _WORD.search(line)][-MOST_LINES:]) or note
    named = [path for path in sorted(changed) if path in text and path not in last]
    return f"{', '.join(named[:MOST_NAMED])}: {last}" if named else last
