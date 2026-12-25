"""The examiner as a program that the kernel starts: one JSON object on stdin, one on stdout.

`{"do": "check" | "suite" | "exercise" | "grade", "seed": "<hex>", …}`. The seed comes this way and
not as an argument, because every process of the user can read the arguments of the others. Beside
it, `exercise` has {family, index} and `grade` {family, index, work, final_text, ended,
calls_together}. The answer has "suite" and "ok", or "suite", "error" (a code) and "detail". The
kernel compares the suite with the one that its rules name, each time.
"""

from __future__ import annotations

import json
import sys
import warnings
from collections.abc import Callable
from pathlib import Path
from typing import Any

from harness_eval.ability.examiner import Attempt, ExamError, Examiner
from harness_eval.ability.suite import VERSION, suite_digest

# The longest last answer of a model is far below this.
MOST_LETTERS = 4 << 20
Request = dict[str, Any]


def _value(request: Request, name: str, kind: type) -> Any:
    found = request.get(name)
    # A bool is an int for Python, and it is none for us.
    if type(found) is not kind:
        raise ExamError("ERR_EXAM_REQUEST", f"`{name}` has to be {kind.__name__}")
    return found


def _families(examiner: Examiner, _request: Request) -> Any:
    return {"families": examiner.families()}


def _check(examiner: Examiner, request: Request) -> Any:
    examiner.check()
    return _families(examiner, request)


def _exercise(examiner: Examiner, request: Request) -> Any:
    return examiner.exercise(_value(request, "family", str), _value(request, "index", int))


def _grade(examiner: Examiner, request: Request) -> Any:
    attempt = Attempt(
        work=Path(_value(request, "work", str)),
        final_text=_value(request, "final_text", str),
        ended=_value(request, "ended", str),
        calls_together=_value(request, "calls_together", int),
    )
    if not attempt.work.is_absolute() or not attempt.work.is_dir():
        raise ExamError("ERR_EXAM_WORK", "`work` has to be a folder with its whole path")
    family, index = _value(request, "family", str), _value(request, "index", int)
    return examiner.grade(family, index, attempt)


ANSWERS: dict[str, Callable[[Examiner, Request], Any]] = {
    "check": _check,
    "suite": _families,
    "exercise": _exercise,
    "grade": _grade,
}


def _read(text: str) -> Request:
    try:
        request = json.loads(text)
    except ValueError as error:
        raise ExamError("ERR_EXAM_REQUEST", "a request is one JSON object") from error
    if not isinstance(request, dict):
        raise ExamError("ERR_EXAM_REQUEST", "a request is one JSON object")
    return request


def _answer(question: str) -> Any:
    request = _read(question)
    what = ANSWERS.get(_value(request, "do", str))
    if what is None:
        raise ExamError("ERR_EXAM_REQUEST", f"`do` has to be one of {', '.join(ANSWERS)}")
    text = _value(request, "seed", str)
    try:
        seed = bytes.fromhex(text)
    except ValueError as error:
        raise ExamError("ERR_EXAM_SEED", "the seed is no hexadecimal text") from error
    return what(Examiner(seed), request)


def main() -> int:
    # Python would print a warning for each odd line of code that a model wrote.
    warnings.simplefilter("ignore")
    said: dict[str, Any] = {"suite": {"version": VERSION, "sha256": suite_digest()}}
    try:
        said["ok"] = _answer(sys.stdin.read(MOST_LETTERS))
    except ExamError as error:
        said |= {"error": error.code, "detail": error.detail}
    print(json.dumps(said, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
