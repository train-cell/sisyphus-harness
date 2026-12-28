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
from collections.abc import Callable, Collection, Iterable, Mapping, Set
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.finding import Finding
from harness_eval.core.known import Known, is_old_test, leave_the_count, near
from harness_eval.core.knows import asks_for_a_test
from harness_eval.core.lost import NothingLost
from harness_eval.core.lot import KnowsTheRightOne, Lot, could_load
from harness_eval.core.objects import Entry, blob_id
from harness_eval.core.person import person_in
from harness_eval.core.place import misplaced
from harness_eval.core.room import Change, File, Room, Stand, split
from harness_eval.core.steps import FAILED, last_lines, run_steps
from harness_eval.core.tests import (
    BROKEN,
    PASSED,
    RUST,
    SAYS_NO,
    Results,
    Why,
    because,
    file_of,
    language_of,
    run_tests,
)
from harness_eval.core.tree import Difference
from harness_eval.core.variants import MOST_MISTAKES, emptied, mistakes, same
from harness_eval.core.witness import judged

STEPS: Final = (
    *("format", "codegen", "licenses", "private-data", "stub-audit", "test-doubles"),
    *("public-plan", "ring0-seal", "frozen-suite"),
    *("lint-python", "types-python", "types-typescript"),
)
# These start code that the change can hold, or build it. The others only read it.
STARTING_STEPS: Final = ("prompt-budget",)
RUST_STEPS: Final = ("lint-rust", "build-rust")
# So many of so many mistakes have to be noticed. Some small ones change nothing at all.
MOST: Final = 4
OF: Final = 5
# So often more mistakes are drawn for a refusal that has not said no to any of the first ones.
MORE_DRAWS: Final = 3
# Two of the versions that are wrong. The others have the words of their mistake as a name.
OLD, HOLLOW = "the code as it was", "functions without anything in them"
# How the name of a test begins when it is about something that the code must not do.
_REFUSES: Final = re.compile(r"(?:test_)?(?:refuses|never)(?:_|\b)")
# What says that nobody can believe the tests of a change. Anything else says nothing about it.
_UNBELIEVED: Final = frozenset({"ERR_WITNESS", "ERR_RUN", "ERR_TESTS", "ERR_LEFT"})


def is_enough(noticed: int, counted: int) -> bool:
    """In whole numbers: `5 * (1 - 0.8)` is a little less than 1. Who has noticed nothing has shown
    nothing, also when there was nothing to notice."""
    return noticed > 0 and OF * noticed >= MOST * counted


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
            self._asks_no_test,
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

    def _asks_no_test(self) -> bool:
        return self.found.add("asks_no_test", asks_for_a_test(self.old, self.code))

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
        why: Why = {}
        results = self._judged(self.candidate, self.new_files, why)
        self.base = self._stand(has_history=True)
        known = [path for path in self.new_files if path in self.room.base]
        before = run_tests(self.base.wall, self.base.tree, known, self.clock.left())
        # In a file that the base cannot load here, nobody knows which of the tests are new.
        closed = set(known) - could_load(before)
        self.new = {n for n in results if n not in before and file_of(n) not in closed}
        # An old test beside them that works no better on the base says nothing about the change.
        fail = {name for name, how in results.items() if how != PASSED}
        self.idle = {name for name in fail if before.get(name, PASSED) != PASSED}
        wrong = [
            f"{name}: {results[name]}{because(why, name)}" for name in sorted(fail - self.idle)
        ]
        if not self.new:
            wrong.append("no test has a new name")
            wrong += [f"nobody can load {path} without the change" for path in sorted(closed)]
        return self.found.add("new_tests", wrong)

    def _judged(self, stand: Stand, files: Collection[str], why: Why | None = None) -> Results:
        """Tests on code of the change, where a "passed" counts."""
        return judged(stand, files, self.code, self.clock.left, why)

    def _wrong_versions(self) -> bool:
        """The new tests, on each version of the code that is wrong, and a few times on the right
        one (`lot.py`). Each version is written in the same way and with the same kind of new words,
        and no test that has to fail lies beside. So whatever a test sees besides the code, a date,
        a number of runs or a neighbour, it sees it with every version: only what the code does says
        which one is right."""
        self.variant = self._stand(self.proof, has_history=True)
        hollow, count = self._hollow()
        old_code = {path: self.old[path] for path in self.code if path in self.old}
        always: dict[str, Change] = {OLD: old_code, **({HOLLOW: hollow} if count else {})}
        made = self._mistakes()
        negative = sorted(name for name in self.new if is_refusal(name))
        lot = self._lot(self.new_files)
        try:
            said, sure = lot.ask_twice(always, made, negative)
            old, on_hollow = said[OLD], said.get(HOLLOW, {})
            red = red_ones(self.new, old, on_hollow, sure)
            # In Rust an empty function ends the test, whatever that has asked. That proves nothing.
            noes = {name for name in red if SAYS_NO in (old.get(name), on_hollow.get(name))}
            noticed = sure | noes
            noticed |= self._heard_later(made.values(), set(negative) - noticed)
        except KnowsTheRightOne as error:
            why = [f"{name} says no to the same code in other words" for name in error.names]
            return self.found.add("asks_the_code", why)
        self.found.add("asks_the_code")
        # A version that nobody could build or load says nothing, neither for the tests nor against
        # them.
        is_silent = bool(count) and self.new.isdisjoint(on_hollow)
        is_red = self.found.add(
            "red_first", () if red else [never_red(self.new, old, on_hollow, is_silent)]
        )
        unnoticed = [HOLLOW] if count and not is_silent and not red else []
        tried = [what for what in made if not could_load(said[what]).isdisjoint(self.new_files)]
        left_over = {what: made[what] for what in tried if not lot.noes(said[what])}
        # A test that loads with nothing but the versions that it knows would leave out the others.
        can_start = 2 * len(tried) >= len(made) and bool(tried or not (made or is_silent))
        if not can_start:
            some = f"{len(tried)} of {len(made)} wrong versions could be started"
            unnoticed.insert(0, f"{some}, so nobody knows what the new tests notice")
        self.found.known, known = self._known_before(left_over)
        unnoticed += [what for what in left_over if what not in known]
        # Whoever reads the change hears about each of them, also when there are few enough.
        told = [*self.found.known.told(), *self._barely_tried()]
        self.found.not_noticed = [*unnoticed, *told]
        noticed_ones = len(tried) - len(left_over)
        if not noticed_ones:
            unnoticed.insert(0, "no new test has noticed a mistake")
        are_noticed = can_start and is_enough(noticed_ones, noticed_ones + len(unnoticed))
        self.found.add("mistakes_noticed", () if are_noticed else unnoticed)
        self.found.negative_total = len(negative)
        self.found.negative_refused = sum(name in noticed for name in negative)
        idle = [f"{name} passes on every wrong version" for name in negative if name not in noticed]
        return self.found.add("refusals", idle) and is_red and are_noticed

    def _lot(self, files: Collection[str]) -> Lot:
        """The new tests in these files. The others are not started, so they say nothing."""
        tests = {name for name in self.new if file_of(name) in files}
        return Lot(lambda code: self._on(self.variant, code, files), self.code, tests)

    def _heard_later(self, first: Iterable[Change], silent: Set[str]) -> set[str]:
        """Who of the silent ones says no to a mistake that is not one of the first ones. A long
        file has many more than are drawn, so a good refusal can miss its own by bad luck. How many
        mistakes the tests notice is counted with the first ones alone. Half of the time that is
        left stays for the old tests."""
        heard, tried, until = set[str](), list(first), self.clock.left() / 2
        for _ in range(MORE_DRAWS):
            left = silent - heard
            more = self._mistakes(tried) if left and self.clock.left() > until else {}
            if not more:
                break
            tried += more.values()
            lot = self._lot(sorted(set(map(file_of, left))))
            heard |= silent & lot.ask_twice({}, more, left)[1]
        return heard

    def _on(self, stand: Stand, code: Change, files: Collection[str]) -> Results:
        """These tests on this code in other words, and then the base is there again."""
        stand.write(_in_other_words(code))
        try:
            return run_tests(stand.wall, stand.tree, files, self.clock.left())
        finally:
            stand.write({path: self.old.get(path) for path in code})

    def _known_before(self, left_over: Mapping[str, Change]) -> tuple[Known, set[str]]:
        """What of it a few old tests notice. They lie in a folder without a file of the tests that
        came with the change."""
        if not left_over:
            return Known(), set()
        stand, limit_s = self._stand(has_history=True), self.clock.left() / 3
        return leave_the_count(
            lambda code, files: self._on(stand, code, files),
            self._near_ones(),
            self.code,
            left_over,
            limit_s,
        )

    def _near_ones(self) -> list[str]:
        """The files of old tests that know most of the changed code."""
        texts = {path: after for path, _, _, after in self._texts()}
        old = [path for path in self.room.base if is_old_test(path)]
        read = {path: (self.base.tree / path).read_text("utf-8", "replace") for path in old}
        return near(texts, read)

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

    def _hollow(self) -> tuple[Change, int]:
        made: dict[str, File | None] = dict(self.code)
        count = 0
        for path, before, file, after in self._texts():
            text = emptied(path, before, after)
            if text is not None:
                made[path] = File(text.encode(), file.mode)
                count += 1
        return made, count

    def _mistakes(self, tried: Collection[Change] = ()) -> dict[str, Change]:
        """Each with its place and its words, and none of those that were tried. Two of them in one
        line can have the same ones."""
        made: dict[str, Change] = {}
        for path, before, file, after in self._texts():
            known = {it.data.decode() for code in tried if (it := code[path]) and it != file}
            for one in mistakes(path, before, after, known):
                what = f"{path}:{one.line}: {one.change}"
                name = f"{what} ({len(made)})" if what in made else what
                made[name] = {**self.code, path: File(one.text.encode(), file.mode)}
        return made

    def _barely_tried(self) -> Iterable[str]:
        """A table and a style have no small mistakes, and a long file has more than we try."""
        tried = {
            path: len(mistakes(path, before, after)) for path, before, _, after in self._texts()
        }
        for path in sorted(path for path, file in self.code.items() if file is not None):
            if not tried.get(path):
                yield f"{path}: nobody has made a mistake in it"
            elif tried[path] == MOST_MISTAKES:
                yield f"{path}: no more than {MOST_MISTAKES} mistakes were tried in it"
        for path in sorted(path for path, file in self.proof.items() if file is not None):
            if language_of(path) is None:
                yield f"{path}: it helps the tests, and nobody has made a mistake in it"

    # ---- everything that was there before ----

    def _nothing_lost(self) -> bool:
        """The tests of the base, as they were, on the new code. So a changed or removed test helps
        nobody."""
        kept = self._stand(self.code, has_history=True)
        asked = NothingLost(self.base, kept, self.code, self._judged, self.clock.left)
        lost = asked.find()
        self.found.judged = len(asked.judged - self.idle)
        self.found.not_judged = asked.not_judged | self.idle
        self.found.not_run = asked.not_run
        near_ones, closed = self._near_ones(), set(map(file_of, self.found.not_judged))
        self.found.near_not_judged = [path for path in near_ones if path in closed]
        return self.found.add("nothing_lost", lost or self._unheard(near_ones, asked.judged))

    def _unheard(self, near_ones: list[str], heard: Collection[str]) -> list[str]:
        """Where nothing old works that could speak about the change, nobody knows what it breaks.
        New files are something else: no old test can know them."""
        tried = len(self.found.not_judged)
        if tried and not heard:
            return [f"no old test works here ({tried} tried)"]
        is_new = all(path not in self.old for path in self.code)
        if not near_ones or is_new or not set(map(file_of, heard)).isdisjoint(near_ones):
            return []
        return [f"no old test that is near to the change works here: {', '.join(near_ones)}"]

    def _report(self) -> bool:
        """Every test that had to fail did, and no program of a test is left."""
        return self.found.add("report")

    def _tested_tree(self) -> bool:
        """After all of this the files of each version are still the ones that were sent: no step
        and no test has made or changed one that the change does not name."""
        strayed = {one for stand in self.stands for one in stand.strayed()}
        return self.found.add("tested_tree", _named(sorted(strayed)))


def _in_other_words(code: Change) -> Change:
    made: dict[str, File | None] = dict(code)
    for path, file in code.items():
        try:
            words = same(path, file.data.decode()) if file is not None else None
        except UnicodeDecodeError:
            # intentionally ignored: a picture or a program has no lines that could be read
            continue
        if file is not None and words is not None:
            made[path] = File(words.encode(), file.mode)
    return made


def red_ones(
    new: Collection[str], old: Results, on_hollow: Results, sure: Collection[str]
) -> set[str]:
    """The tests that somebody has seen saying no without the change. One that the old code cannot
    even begin, because it uses something that is new, is asked about the functions without anything
    in them. In Rust such a function ends the test, whatever that has asked.

    An error can also end a test because the old code goes wrong where the change gives an answer.
    That is a no when the test is one of the `sure` ones, which notice a small mistake: with those
    nothing is missing that it could trip over."""
    begun = could_load(old)
    red = {name for name in new if old.get(name) == SAYS_NO}
    for name in set(new) - red:
        noes = (SAYS_NO, BROKEN) if language_of(file_of(name)) == RUST else (SAYS_NO,)
        cannot_begin = file_of(name) not in begun or old.get(name) == BROKEN
        is_ended = name in sure and BROKEN in (old.get(name), on_hollow.get(name))
        if cannot_begin and (is_ended or on_hollow.get(name) in noes):
            red.add(name)
    return red


def never_red(new: set[str], old: Results, on_hollow: Results, is_silent: bool) -> str:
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
    if ended := sum(old.get(name) == BROKEN for name in new):
        text += f", {ended} ended there with an error and noticed no small mistake"
    passed = sum(PASSED in (old.get(name), on_hollow.get(name)) for name in new)
    return f"no new test says no without the change: {text}, and {passed} pass without it"


def _named(strayed: Iterable[Difference]) -> list[str]:
    return [f"{one.path} is {one.fate}" for one in strayed]


def is_refusal(name: str) -> bool:
    """`file::a > b > refuses …`, or in Python `file::Class::test_refuses_…[numbers]`."""
    title = name.split("::", 1)[1].rsplit(" > ", 1)[-1]
    return any(map(_REFUSES.match, (title, title.split("[", 1)[0].rsplit("::", 1)[-1])))
