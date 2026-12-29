"""Whether a change has broken something that the tests of the base know.

They run on the new code as they were, and so does the base itself wherever one of them did not
pass. A test that cannot work behind the wall fails there too. It says nothing, and its name stands
in the answer. What works on the base is tried on the new code once more and with more patience,
because a busy computer makes a test fail too. The answer says when nothing came from a test.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Collection, Iterable
from dataclasses import replace
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.room import Change, Stand
from harness_eval.core.talk import Program
from harness_eval.core.tests import (
    LOOSE,
    PASSED,
    PYTHON,
    RUST,
    SCRIPT,
    Results,
    Why,
    because,
    elsewhere,
    file_of,
    language_of,
    names_in,
    run_tests,
)
from harness_eval.core.wall import PATIENT

type Judged = Callable[[Stand, Collection[str], Why], Results]

# The tests of a page need a browser and a server.
PAGES: Final = "apps/"
_BROWSER: Final = re.compile(r"apps/.*\.spec\.tsx?")
_CRATE: Final = re.compile(r"(crates/[^/]+/).*")
# Which languages a change touches is a rule of the check script, and the one of the base counts.
_ASK: Final = """import json, sys
sys.path.insert(0, "scripts")
from harness_dev.check import languages_of
print(json.dumps(sorted(languages_of(sys.argv[1:]))))
"""


class NothingLost:
    """`base` holds the old code, and `kept` the new one with the old tests."""

    def __init__(
        self, base: Stand, kept: Stand, code: Change, judged: Judged, left: Callable[[], float]
    ) -> None:
        self._base, self._kept, self._code = base, kept, code
        self._judged, self._left = judged, left
        self.judged: set[str] = set()
        self.not_judged: set[str] = set()
        self.not_run: dict[str, int] = {}

    def find(self) -> list[str]:
        """What worked before and does not work now."""
        touched = self._languages()
        asked, apart = set[str](), set[str]()
        for path in self._base.files:
            language, other = language_of(path), elsewhere(path)
            if (known := language or other) is None:
                continue
            if known not in touched:
                self.not_run[known] = self.not_run.get(known, 0) + 1
            else:
                (asked if language is not None else apart).add(path)
        now = self._judged(self._kept, asked, {})
        # Some take their cases out of a table of the code, and whoever takes a line out of it
        # takes the test with it.
        gone = self._names(asked) - now.keys()
        # One that is left out has not passed. The code can decide that, so the base is asked too.
        open_files = {file_of(name) for name in gone | _not_passed(now)}
        before = self._on_the_base(open_files)
        self.not_judged = _not_passed(before) | self._of_a_page() | apart
        lost = lost_ones(before, now)
        # What works on the base says something, also when it says no.
        self.judged = {name for name, how in now.items() if how == PASSED} - self.not_judged
        self.judged |= {name for name in lost if before.get(name) == PASSED}
        why: Why = {}
        patient = replace(self._kept, wall=replace(self._kept.wall, quiet=PATIENT))
        again = self._judged(patient, {file_of(name) for name in lost}, why)
        still = sorted(name for name in lost_ones(before, again) if name in lost)
        return [f"{name}{because(why, name)}" for name in still]

    def _languages(self) -> set[str]:
        words = [str(self._base.wall.tools.python), "-P", "-c", _ASK, *sorted(self._code)]
        (heard,) = self._base.wall.run_all([Program(words)], self._base.tree, self._left())
        try:
            found = set(json.loads(heard.out))
        except (ValueError, TypeError):
            why = f"the check script does not say what a change touches: {heard.why}"
            raise CoreError("ERR_STEPS", why) from None
        return found

    def _names(self, asked: Iterable[str]) -> set[str]:
        """In Rust only a package that was changed can have lost a test, and each one has to be
        built for the question."""
        crates = {found[1] for path in self._code if (found := _CRATE.fullmatch(path))}
        files = [
            path
            for path in asked
            if language_of(path) in (SCRIPT, PYTHON)
            or (language_of(path) == RUST and path.startswith(tuple(crates)))
        ]
        return self._asked_of_the_base(names_in, files)

    def _on_the_base(self, files: Collection[str]) -> Results:
        return self._asked_of_the_base(run_tests, files)

    def _asked_of_the_base[Found](self, ask: Callable[..., Found], files: Collection[str]) -> Found:
        """No code of the change works there. So when it goes wrong, that is not its fault."""
        try:
            return ask(self._base.wall, self._base.tree, files, self._left())
        except CoreError as error:
            if error.code == "ERR_TIME":
                raise
            raise CoreError("ERR_BASE", f"on the base, {error.message}") from None

    def _of_a_page(self) -> set[str]:
        """They need a server on the loopback network, which is closed here."""
        if not any(path.startswith(PAGES) for path in self._code):
            return set()
        return {path for path in self._kept.files if is_page(path)}


def is_page(path: str) -> bool:
    """A test that opens a page in a browser."""
    return _BROWSER.fullmatch(path) is not None


def _not_passed(found: Results) -> set[str]:
    return {name for name, how in found.items() if how != PASSED}


def lost_ones(before: Results, now: Results) -> set[str]:
    """What worked before and does not now, and each error outside of the tests that is new: with
    one of those every test of a file can still have passed."""
    works = {name for name, how in before.items() if how == PASSED}
    loose = {name for name in now if name.endswith(f"::{LOOSE}") and name not in before}
    return loose | {name for name in works if now.get(name) != PASSED}
