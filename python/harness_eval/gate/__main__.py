"""The gate as a program that the kernel starts: one JSON object on stdin, one on stdout.

`{"do": "decide", "folder": …, "facts": {…}}` gives the decision about a candidate.
`{"do": "question", …, "new_is": "A" | "B", "old": {…}, "new": {…}}` gives the question for the
critic, where `old` and `new` have {files, asks_for}.
`{"do": "drift", "folder": …, "facts": {…}}` says whether all live parts together are as good as the
last good state.
`folder` has the declaration of the trial and its runs. The answer has "policy_sha256" and "ok", or
"policy_sha256", "error" (a code) and "detail". The kernel compares the digest with that of its own
rules, each time. A fault of the gate itself is an answer too, with its kind and its place alone.
"""

from __future__ import annotations

import json
import sys
from collections.abc import Callable
from pathlib import Path
from traceback import extract_tb
from typing import Any, Final

from harness_eval.gate.critic import NEEDS_OWNER, question, side
from harness_eval.gate.decide import decide
from harness_eval.gate.decision import shown
from harness_eval.gate.drift import settle
from harness_eval.gate.errors import GateError
from harness_eval.gate.evidence import gather, read_runs
from harness_eval.gate.facts import WRONG, parse, parse_states
from harness_eval.gate.policy import Policy, load
from harness_eval.gate.tasks import places_of_states
from harness_eval.gate.trial import BASELINE, CANDIDATE, FILE, read

# The files of two versions are far below this.
MOST_LETTERS: Final = 4 << 20
FAULT: Final = "ERR_GATE_FAULT"
OWN: Final = Path(__file__).parents[1]
Request = dict[str, Any]


def _value(request: Request, name: str, kind: type) -> Any:
    found = request.get(name)
    if type(found) is not kind:
        raise GateError(WRONG, f"`{name}` has to be {kind.__name__}")
    return found


def _texts(request: Request, name: str) -> tuple[str, ...]:
    found = _value(request, name, list)
    if not all(isinstance(one, str) for one in found):
        raise GateError(WRONG, f"`{name}` is a list of texts")
    return tuple(found)


def _decide(folder: Path, policy: Policy, request: Request) -> Any:
    return decide(gather(parse(request.get("facts")), folder), policy).to_json()


def _drift(folder: Path, policy: Policy, request: Request) -> Any:
    states = parse_states(request.get("facts"))
    places = places_of_states(folder, states.state_id, states.live)
    runs = read_runs(states, read(folder / FILE), folder, places)
    return settle(states, runs, policy).to_json()


def _question(folder: Path, policy: Policy, request: Request) -> Any:
    evidence = gather(parse(request.get("facts")), folder)
    sides = []
    for name, arm in (("old", BASELINE), ("new", CANDIDATE)):
        given = _value(request, name, dict)
        files = _value(given, "files", dict)
        if not all(isinstance(text, str) for text in files.values()):
            raise GateError(NEEDS_OWNER, "a file is no text, so a person reads it")
        sides.append(side(evidence, arm, files, _texts(given, "asks_for")))
    old, new = sides
    return {"goal": question(evidence.facts, old, new, _value(request, "new_is", str), policy)}


ANSWERS: Final[dict[str, Callable[[Path, Policy, Request], Any]]] = {
    "decide": _decide,
    "question": _question,
    "drift": _drift,
}


def _answer(text: str, policy: Policy) -> Any:
    try:
        request = json.loads(text)
    except ValueError as error:
        raise GateError(WRONG, "a request is one JSON object") from error
    if not isinstance(request, dict):
        raise GateError(WRONG, "a request is one JSON object")
    what = ANSWERS.get(_value(request, "do", str))
    if what is None:
        raise GateError(WRONG, f"`do` has to be one of {', '.join(ANSWERS)}")
    folder = Path(_value(request, "folder", str))
    if not folder.is_absolute() or not folder.is_dir():
        raise GateError(WRONG, "`folder` has to be a folder with its whole path")
    return what(folder, policy, request)


def _where(error: Exception) -> str:
    """The kind of a fault and the last line of our own that it came through. Its words stay here,
    because they could hold a task or a solution."""
    way = extract_tb(error.__traceback__)
    last = [one for one in way if Path(one.filename).is_relative_to(OWN)][-1]
    return f"{type(error).__name__}, {Path(last.filename).name}:{last.lineno}"


def main() -> int:
    said: dict[str, Any] = {"policy_sha256": None}
    try:
        policy = load()
        said["policy_sha256"] = policy.sha256
        said["ok"] = _answer(sys.stdin.read(MOST_LETTERS), policy)
    except GateError as error:
        # The name of something in a file can stand in it, also one that nobody can write down.
        said |= {"error": error.code, "detail": shown(error.detail)}
    except Exception as error:  # noqa: BLE001 - nothing passes, and the kernel hears where it was
        said |= {"error": FAULT, "detail": _where(error)}
    print(json.dumps(said, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
