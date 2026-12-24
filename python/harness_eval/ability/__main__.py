"""The examiner as a program: one JSON object in each line of stdin, one answer in each of stdout.

The first line opens it: `{"do": "open", "seed": "<hex>"}`. The seed comes this way and not as an
argument, because every process of the user can read the arguments of the others. After that:
`exercise {family, index}` and `grade {family, index, work, final_text, ended, calls_together}`.
An answer is `{"ok": …}` or `{"error": CODE, "detail": …}`. The end of stdin ends the program.
"""

from __future__ import annotations

import json
import sys
import warnings
from collections.abc import Callable
from pathlib import Path
from typing import Any

from harness_eval.ability.examiner import Attempt, ExamError, Examiner

Request = dict[str, Any]


def _value(request: Request, name: str, kind: type) -> Any:
    found = request.get(name)
    # A bool is an int for Python, and it is none for us.
    if type(found) is not kind:
        raise ExamError("ERR_EXAM_REQUEST", f"`{name}` has to be {kind.__name__}")
    return found


def _open(request: Request) -> Examiner:
    if request.get("do") != "open":
        raise ExamError("ERR_EXAM_CLOSED", "the first request has to be `open`")
    try:
        seed = bytes.fromhex(_value(request, "seed", str))
    except ValueError as error:
        raise ExamError("ERR_EXAM_SEED", "the seed is no hexadecimal text") from error
    examiner = Examiner(seed)
    examiner.check()
    return examiner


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
    "exercise": _exercise,
    "grade": _grade,
}


def _read(line: str) -> Request:
    try:
        request = json.loads(line)
    except ValueError as error:
        raise ExamError("ERR_EXAM_REQUEST", "a request is one line of JSON") from error
    if not isinstance(request, dict):
        raise ExamError("ERR_EXAM_REQUEST", "a request is a JSON object")
    return request


def _answer(examiner: Examiner | None, line: str) -> tuple[Examiner, Any]:
    request = _read(line)
    if examiner is None:
        examiner = _open(request)
        return examiner, examiner.suite()
    what = ANSWERS.get(str(request.get("do")))
    if what is None:
        raise ExamError("ERR_EXAM_REQUEST", "`do` has to be exercise or grade")
    return examiner, what(examiner, request)


def main() -> int:
    # Python would print a warning for each odd line of code that a model wrote.
    warnings.simplefilter("ignore")
    examiner = None
    for line in sys.stdin:
        said: dict[str, Any]
        try:
            examiner, value = _answer(examiner, line)
            said = {"ok": value}
        except ExamError as error:
            said = {"error": error.code, "detail": error.detail}
        print(json.dumps(said, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
