"""What has to be true of a change of the core before a gate looks at it (plan §10.8, H10).

The base is the last commit of the installation. Every check stands in the answer with its name and,
when it failed, with a reason for a person. A check that cannot be made at all ends the program
without an answer, because that says nothing about the change.

One version of the code has everything, and there only the tools of the base work, which read.
Wherever code of the change is started, nothing lies that it is measured with, nobody can write the
code, and what the tests say is believed only as `witness.py` says.
"""

from __future__ import annotations

import re
import secrets
import time
from collections.abc import Callable, Collection, Iterable
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.finding import Finding
from harness_eval.core.lost import NothingLost
from harness_eval.core.objects import Entry, blob_id
from harness_eval.core.person import person_in
from harness_eval.core.place import misplaced
from harness_eval.core.room import Change, File, Room, Stand, split
from harness_eval.core.steps import FAILED, last_lines, run_steps
from harness_eval.core.tests import (
    BROKEN,
    NOT_LOADED,
    PASSED,
    RUST,
    SAYS_NO,
    Results,
    file_of,
    language_of,
    run_tests,
)
from harness_eval.core.tree import Difference
from harness_eval.core.variants import emptied, mistakes, same
from harness_eval.core.witness import judged

STEPS: Final = (
    *("format", "codegen", "licenses", "private-data", "stub-audit", "test-doubles"),
    *("public-plan", "ring0-seal", "frozen-suite"),
    *("lint-python", "types-python", "types-typescript"),
)
# These start code that the change can hold, or build it. The others only read it.
STARTING_STEPS: Final = ("prompt-budget",)
RUST_STEPS: Final = ("lint-rust", "build-rust")
# Of the wrong versions so many have to be noticed. Some small mistakes change nothing at all.
LEAST_NOTICED: Final = 0.8
# How the name of a test begins when it is about something that the code must not do.
_REFUSES: Final = re.compile(r"(?:test_)?(?:refuses|never)(?:_|\b)")
# What says that nobody can believe the tests of a change. Anything else says nothing about it.
_UNBELIEVED: Final = frozenset({"ERR_WITNESS", "ERR_RUN", "ERR_TESTS", "ERR_LEFT"})


class Clock:
    def __init__(self, limit_s: float) -> None:
        self._end = time.monotonic() + limit_s

    def left(self) -> float:
        return self._end - time.monotonic()


def _is_rust(change: Change) -> bool:
    return any(path.startswith(("crates/", "apps/desktop/")) for path in change)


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
        self.found = Finding(room.commit)
        self.stands: list[Stand] = []

    def run(self) -> Finding:
        """The cheap questions come first. After a no the expensive ones have no sense."""
        steps: list[Callable[[], bool]] = [
            self._base,
            self._parts,
            self._in_place,
            self._reading,
            self._starting,
            self._new_tests,
            self._wrong_versions,
            self._nothing_lost,
            self._report,
            self._tested_tree,
        ]
        try:
            for step in steps:
                if not step():
                    break
        except CoreError as error:
            if error.code not in _UNBELIEVED:
                raise
            code = error.code if error.code == "ERR_LEFT" else ""
            self.found.add("report", [error.message], code)
        return self.found

    def _stand(self, *changes: Change, has_history: bool = False, is_whole: bool = False) -> Stand:
        """Its folder has a name that says nothing, so no test knows which version it is asked
        about. The name is short, because the address of a kernel has to fit behind it."""
        name = secrets.token_hex(2)
        made = self.room.stand(name, *changes, has_history=has_history, is_whole=is_whole)
        self.stands.append(made)
        return made

    # ---- what was sent ----

    def _base(self) -> bool:
        """The files that the change starts from are those of the last commit."""
        base, wrong = self.room.whole, []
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
        wrong = misplaced(self.change, self.room.whole)
        if not wrong:
            self.whole = self._stand(self.change, has_history=True, is_whole=True)
            hidden = self.whole.hidden(self.change)
            wrong = [f"git does not name {path}, so no step would read it" for path in hidden]
        return self.found.add("in_place", wrong)

    # ---- the steps of the check script ----

    def _reading(self) -> bool:
        """They see the whole repository and how the person is called, and they start nothing of
        the change."""
        person = person_in(self.whole.tree / ".cache")
        self._steps(self.whole, STEPS, env=person)
        return self.found.is_good

    def _starting(self) -> bool:
        self.candidate = self._stand(self.change, has_history=True)
        self._steps(self.candidate, STARTING_STEPS)
        if _is_rust(self.change):
            self._steps(self.candidate, RUST_STEPS, builds=True)
        return self.found.is_good

    def _steps(
        self,
        stand: Stand,
        names: Iterable[str],
        env: dict[str, str] | None = None,
        builds: bool = False,
    ) -> None:
        found = run_steps(stand, names, self.clock.left(), env=env, builds=builds)
        for name in names:
            step = found[name]
            is_wrong = step.status == FAILED
            words = [last_lines(stand, name, step.note, self.change)] if is_wrong else []
            self.found.add(name, words)

    # ---- the new tests ----

    def _new_tests(self) -> bool:
        results = self._judged(self.candidate, self.new_files)
        self.base = self._stand(has_history=True)
        known = [path for path in self.new_files if path in self.room.base]
        before = run_tests(self.base.wall, self.base.tree, known, self.clock.left())
        self.new = {name for name in results if name not in before}
        wrong = [f"{name}: {how}" for name, how in sorted(results.items()) if how != PASSED]
        if not self.new:
            wrong.append("no test has a new name")
        return self.found.add("new_tests", wrong)

    def _judged(self, stand: Stand, files: Collection[str]) -> Results:
        """Tests on code of the change, where a "passed" counts."""
        return judged(stand, files, self.code, self.clock.left)

    def _wrong_versions(self) -> bool:
        """The new tests, on each version of the code that is wrong. Here a failure counts, and
        whoever has written the tests could always make them fail. So nothing goes along that has
        to fail anyway."""
        self.variant = self._stand(self.proof, has_history=True)
        in_other_words = self._on(self._same(), self._judged)
        knows = sorted(name for name in self.new if in_other_words.get(name) != PASSED)
        if not self.found.add("asks_the_code", [f"{name} knows it by its text" for name in knows]):
            return False
        old = self._on({})
        hollow, count = self._hollow()
        on_hollow = self._on(hollow) if count else {}
        # A version that nobody could build or load says nothing, neither for the tests nor against
        # them.
        is_silent = bool(count) and self.new.isdisjoint(on_hollow)
        red = {
            name
            for name in self.new
            if old.get(name) == SAYS_NO
            # It cannot even begin on the old code, because it uses something that is new.
            or (old.get(name, BROKEN) == BROKEN and on_hollow.get(name) == SAYS_NO)
        }
        # In Rust an empty function ends the test, whatever that has asked.
        reached = {
            name
            for name in self.new
            if language_of(file_of(name)) == RUST and on_hollow.get(name) == BROKEN
        }
        is_red = self.found.add(
            "red_first", () if red or reached else [_never_red(self.new, old, on_hollow, is_silent)]
        )
        noticed = set(red)
        is_unnoticed = count and not is_silent and not red and not reached
        unnoticed = ["functions without anything in them"] if is_unnoticed else []
        made = tried = 0
        for change, what in self._mistakes():
            made += 1
            said = self._on(change)
            closed = {file_of(name) for name in said if name.endswith(f"::{NOT_LOADED}")}
            if closed.issuperset(self.new_files):
                continue  # Nobody can start this version, so it says nothing about the tests.
            tried += 1
            against = {
                name
                for name in self.new
                if file_of(name) not in closed and said.get(name) != PASSED
            }
            noticed |= against
            if not against:
                unnoticed.append(what)
        if (made or is_silent) and not tried:
            unnoticed.append("no wrong version could be started, so nobody knows what they notice")
        is_enough = len(unnoticed) <= tried * (1 - LEAST_NOTICED)
        self.found.add("mistakes_noticed", () if is_enough else unnoticed)
        negative = sorted(name for name in self.new if is_refusal(name))
        self.found.negative_total = len(negative)
        self.found.negative_refused = sum(name in noticed for name in negative)
        idle = [f"{name} passes on every wrong version" for name in negative if name not in noticed]
        return self.found.add("refusals", idle) and is_red and is_enough

    def _on(
        self, code: Change, ask: Callable[[Stand, Collection[str]], Results] | None = None
    ) -> Results:
        """The new tests on the base with this code, and then the base is there again."""
        self.variant.write(code)
        try:
            if ask is not None:
                return ask(self.variant, self.new_files)
            tree, left = self.variant.tree, self.clock.left()
            return run_tests(self.variant.wall, tree, self.new_files, left)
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
        nobody."""
        kept = self._stand(self.code, has_history=True)
        asked = NothingLost(self.base, kept, self.code, self._judged, self.clock.left)
        lost = asked.find()
        self.found.not_judged = asked.not_judged
        self.found.not_run = asked.not_run
        return self.found.add("nothing_lost", lost)

    def _report(self) -> bool:
        """Every test that had to fail did, and no program of a test is left."""
        return self.found.add("report")

    def _tested_tree(self) -> bool:
        """After all of this the files of each version are still the ones that were sent: no step
        and no test has made or changed one that the change does not name."""
        strayed = {one for stand in self.stands for one in stand.strayed()}
        return self.found.add("tested_tree", _named(sorted(strayed)))


def _never_red(new: set[str], old: Results, on_hollow: Results, is_silent: bool) -> str:
    """Why nobody has seen a new test say no without the change. Only what was really seen."""
    if all(old.get(name) == PASSED for name in new):
        return "every new test passes without the change"
    closed = new - old.keys()
    text = f"{len(closed)} of {len(new)} new tests could not be started on the old code"
    if is_silent:
        return (
            f"{text}, and the version with nothing in its functions could not be built or loaded. "
            "So nobody knows whether they are red without the change"
        )
    passed = sum(PASSED in (old.get(name), on_hollow.get(name)) for name in new)
    return f"no new test says no without the change: {text}, and {passed} pass without it"


def _named(strayed: Iterable[Difference]) -> list[str]:
    return [f"{one.path} is {one.fate}" for one in strayed]


def is_refusal(name: str) -> bool:
    """`file::a > b > refuses …`, or in Python `file::Class::test_refuses_…[numbers]`."""
    title = name.split("::", 1)[1].rsplit(" > ", 1)[-1]
    return any(map(_REFUSES.match, (title, title.split("[", 1)[0].rsplit("::", 1)[-1])))
