"""What the author of a change is asked for, in two steps: tests first, then the change (plan §10.8
steps 4 and 5). It holds what the kernel has counted and the names of files. No word of a person and
of no model gets in, so nothing in it can be an instruction of somebody else.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import replace
from typing import Final

from harness_eval.core.check import MOST, OF
from harness_eval.core.closed import CLOSED, INSTEAD

from harness_evolve.core.slice import Slice
from harness_evolve.observe.cases import Case
from harness_evolve.propose.words import weakness

TESTS, PATCH = "tests", "patch"
_ABOUT: Final = """\
You work on the program in this folder. It is a copy without a history of its own.

What goes wrong: {weakness} Code of the cause: {cause}. Seen in {count} tasks.
The code that this is about:
{files}
It is used by:
{callers}
Tests that know it:
{tests}{gap}
"""
_TESTS: Final = """
Write tests, and change nothing else in this step.
- They stand in new files below `{proofs}`, in the form of the tests that are there.
- They fail now, in an assertion, because of what goes wrong. A test that passes already proves
  nothing.
- At least {negative} of them are about something that the code has to refuse or must never do.
  Their names begin with "refuses" or "never" (in Python with `test_refuses_` or `test_never_`), and
  each one can tell the right code from code without that limit. Inputs in Greek belong to them.
- Each function of ours that they need is the real one.
- They ask what the code does. A test that reads the text of the code, or the name of its folder,
  proves nothing.
- They ask for each part of a condition by itself, and for both sides of each limit. Afterwards
  small mistakes are put into the new lines of the code, such as `<` for `<=`, another number or a
  condition without one of its parts. The tests have to notice at least {most} of {of}.
- They work behind a wall, also when they are right. There a test cannot
{closed}
  What works there instead:
{instead}
"""
_PATCH: Final = """
The new tests are there:
{proofs}
Make them pass with the smallest change of the code that this is about.
- You may change the files that are named above, and add a file beside them.
- Every test that passes now still passes. No test is changed.
- Write no line that the new tests do not ask about: they have to notice at least {most} of {of}
  small mistakes that are put into your lines afterwards. A line that leaves no place for one, such
  as a mere call or a line less, is not enough by itself.
- A file that is made out of others, a dependency, a rule, a limit and a check are not yours to
  change.
"""


def order_for(step: str, case: Case, about: Slice, negative: int, proofs: Iterable[str]) -> str:
    text = _ABOUT.format(
        weakness=weakness(replace(case, language="en")),
        cause=case.cause,
        count=len(case.occasions),
        files=_listed(about.files),
        callers=_listed(about.callers),
        tests=_listed(about.tests),
        gap="" if about.is_complete else "\nThe index does not see every use. Look for more.",
    )
    if step == TESTS:
        closed, instead = (_below(names) for names in ([one.does for one in CLOSED], INSTEAD))
        return text + _TESTS.format(
            proofs=about.proofs,
            negative=negative,
            closed=closed,
            instead=instead,
            most=MOST,
            of=OF,
        )
    return text + _PATCH.format(proofs=_listed(proofs), most=MOST, of=OF)


def _below(names: Iterable[str]) -> str:
    return "\n".join(f"  - {name}" for name in names)


def _listed(paths: Iterable[str]) -> str:
    return "\n".join(f"- {path}" for path in paths) or "- nothing that the index knows"
