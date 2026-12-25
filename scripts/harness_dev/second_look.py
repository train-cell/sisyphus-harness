"""A test file that failed beside everything else runs once more, alone (docs/DECISIONS.md, D53).

A whole check runs thousands of tests at once, and some of them ask how long something takes. On a
busy computer one of these can be too slow, and that says nothing about the code. A second look says
which it was. It is never silent: the report, the summary and the evidence name each test that
needed it, and both logs stay. Nobody looks again when more files failed, or when anything else is
wrong.
"""

from __future__ import annotations

from typing import TypedDict

from harness_dev.repo import CheckError
from harness_dev.results import FAILED as FAILED_TEST
from harness_dev.results import NOT_LOADED, OUTSIDE, SKIPPED
from harness_dev.results import PASSED as PASSED_TEST
from harness_dev.steps import FAILED, PASSED, Context, Outcome, run_alone

# More files than this do not fail by accident.
MOST_FILES = 3


class SecondLook(TypedDict):
    step: str
    file: str
    # The tests that had failed at first.
    tests: list[str]
    passed: bool


def look_again(context: Context, finished: dict[str, tuple[Outcome, float]]) -> list[SecondLook]:
    """Looks again at the few files that failed, and gives their steps the result."""
    failed = {name: out for name, (out, _s) in finished.items() if out.status == FAILED}
    files = [(step, file) for step, out in failed.items() for file in out.failed_files]
    if len(files) > MOST_FILES or not all(out.failed_files for out in failed.values()):
        return []
    looks = [look_at(context, step, file, failed[step].tests) for step, file in files]
    for step, outcome in failed.items():
        mine = [look for look in looks if look["step"] == step]
        if all(look["passed"] for look in mine):
            names = ", ".join(look["file"] for look in mine)
            note = f"{len(outcome.tests)} test(s), at a second look: {names}"
            finished[step] = (Outcome(PASSED, note, outcome.tests), finished[step][1])
    return looks


def look_at(context: Context, step: str, file: str, tests: dict[str, str]) -> SecondLook:
    """Runs one file alone. When it is good now, its results take the place of the first ones."""
    first = {name: state for name, state in tests.items() if name.startswith(f"{file}::")}
    lost = sorted(name for name, state in first.items() if state == FAILED_TEST)
    second: dict[str, str] = {}
    is_good = False
    try:
        again = run_alone(context, step, file)
        second = again.tests
        is_good = again.problem is None and makes_up_for(first, second)
    except (CheckError, OSError, ValueError, KeyError) as error:
        print(f"the second look at {file} could not run: {type(error).__name__}: {error}")
    if is_good:
        for name in first:
            del tests[name]
        tests.update(second)
    else:
        # A test may have failed only now. Then the report does not call it good.
        tests.update({name: state for name, state in second.items() if state == FAILED_TEST})
    return {"step": step, "file": file, "tests": lost, "passed": is_good}


def makes_up_for(first: dict[str, str], second: dict[str, str]) -> bool:
    """What was there has to be there again, so that a test cannot get away, and it has to pass.
    Only a test that was skipped at first may be skipped again. When the file could not be loaded or
    a hook of it failed, nobody knows which one that was, and then none may be skipped."""
    before = {name for name in first if not name.endswith((NOT_LOADED, OUTSIDE))}
    is_known = len(before) == len(first)
    may_skip = {name for name in before if is_known and first[name] == SKIPPED}
    return (
        bool(second)
        and before <= second.keys()
        and all(
            state == PASSED_TEST or (state == SKIPPED and name in may_skip)
            for name, state in second.items()
        )
    )
