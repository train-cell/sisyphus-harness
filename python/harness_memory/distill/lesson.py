"""The run of the teacher, as the author of the skill sees it.

Only a run whose checks passed with evidence can teach. Its text goes into a prompt and later into a
skill, so the person has read this very text and said yes to it, and nothing private is in it.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Final

from harness_protocol.canonical import canonical_sha256

from harness_memory.distill.clean import private_in
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Caller, Json

TEXT_LETTERS: Final = 4_000
STEPS: Final = 400
_MEMBERS: Final = frozenset(
    {
        "task_id", "goal", "steps", "written", "answer", "checks", "run_id", "model_id",
        "from_outside", "approved",
    }
)  # fmt: skip
# Tools whose answers other people write: pages, other programs' servers, messages. What a command
# fetched is not seen here; the person reads the text.
_OUTSIDE: Final = frozenset({"network", "browser", "mcp", "gateway"})
# These change files, so also one short line that they got is a part of the solution.
_CHANGES: Final = frozenset({"edit", "write"})


@dataclass(frozen=True, slots=True)
class Step:
    did: str
    saw: str


@dataclass(frozen=True, slots=True)
class Lesson:
    task_id: str
    goal: str
    steps: tuple[Step, ...]
    # What the teacher wrote into files, and its last words. A skill must not contain them.
    written: tuple[str, ...]
    answer: str
    run_id: str
    model_id: str
    # The kinds of tools through which words of others came into the run. The mark goes with the
    # lesson to the author and into the proposal.
    from_outside: tuple[str, ...]
    # Names this lesson, and is what the person said yes to.
    sha256: str


def approval_digest(lesson: Json) -> str:
    """What a yes covers: everything but the yes."""
    return canonical_sha256({name: value for name, value in lesson.items() if name != "approved"})


def read_lesson(lesson: Json, private_words: Iterable[str] = ()) -> Lesson:
    """The lesson, or the reason why nothing may be learned from it."""
    _shape(lesson)
    checks = lesson["checks"]
    failed = [check["check_id"] for check in checks if check.get("outcome") != "passed"]
    proven = [
        check for check in checks if check.get("outcome") == "passed" and check.get("evidence")
    ]
    if failed or not proven:
        raise MemoryFailure(
            "ERR_LESSON_UNPROVEN",
            f"not every check of the run passed: {', '.join(failed)[:200]}"
            if failed
            else "no check of the run has evidence, and the word of a model proves nothing",
        )
    digest = approval_digest(lesson)
    approved = lesson.get("approved")
    if not isinstance(approved, dict) or approved.get("sha256") != digest:
        raise MemoryFailure(
            "ERR_LESSON_NOT_APPROVED",
            "the person has not said yes to this text"
            if not approved
            else "the text was changed after the person said yes to it",
        )
    found = private_in({**lesson, "approved": None}, private_words)
    if found:
        raise MemoryFailure("ERR_LESSON_PRIVATE", f"the lesson has {', '.join(found)} in it")
    return Lesson(
        task_id=lesson["task_id"],
        goal=lesson["goal"],
        steps=tuple(Step(step["did"], step["saw"]) for step in lesson["steps"]),
        written=tuple(lesson["written"]),
        answer=lesson["answer"],
        run_id=lesson["run_id"],
        model_id=lesson["model_id"],
        from_outside=tuple(lesson["from_outside"]),
        sha256=digest,
    )


def _shape(lesson: Json) -> None:
    def is_text(value: Any) -> bool:
        return isinstance(value, str)

    if not isinstance(lesson, dict):
        raise MemoryFailure("ERR_LESSON", "this is no lesson")
    texts = ("task_id", "goal", "answer", "run_id", "model_id")
    lists = ("steps", "written", "checks", "from_outside")
    unknown = sorted(set(lesson) - _MEMBERS)
    is_right = (
        not unknown
        and all(is_text(lesson.get(name)) for name in texts)
        and all(isinstance(lesson.get(name), list) for name in lists)
        and all(
            isinstance(step, dict)
            and set(step) == {"did", "saw"}
            and all(map(is_text, step.values()))
            for step in lesson["steps"]
        )
        and all(map(is_text, (*lesson["written"], *lesson["from_outside"])))
        and all(isinstance(it, dict) and is_text(it.get("check_id")) for it in lesson["checks"])
        and lesson["task_id"]
        and lesson["goal"].strip()
    )
    if not is_right:
        raise MemoryFailure(
            "ERR_LESSON",
            f"a lesson has no member {unknown[0]!r:.60}" if unknown else "this is no lesson",
        )


def draft_of_run(system: Caller, run_id: str, task_id: str, model_id: str | None) -> Json:
    """The lesson of a run in the kernel, for the person to read, to shorten and to approve.
    `model_id` is what the person has typed; the record of the run counts, when it names a model."""
    run = system.call("run.get", {"run_id": run_id})
    contract = run["contract"]
    receipt = run.get("receipt")
    if receipt is None or receipt["terminal_state"] != "succeeded":
        raise MemoryFailure("ERR_LESSON_UNPROVEN", "the run has not succeeded")
    project = contract["project"]["project_id"]
    steps: list[Json] = []
    open_steps: dict[str, Json] = {}
    # What the model gave to its tools, until the call says what kind of tool it is.
    given: dict[str, list[str]] = {}
    written: list[str] = []
    outside: set[str] = set()
    answer = ""
    worked = ""
    after = 0
    while True:
        page = system.call("run.events", {"run_id": run_id, "after_seq": after, "limit": 200})
        for event in page["events"]:
            kind, payload = event["event_type"], event["payload"]
            call = str(payload.get("call_id"))
            if kind == "tool_start":
                step: Json = {
                    "did": f"{payload.get('tool', '')}: {payload.get('summary', '')}",
                    "saw": "",
                }
                steps.append(step)
                open_steps[call] = step
                tool_class = str(payload.get("tool_class", "unknown"))
                if tool_class in _OUTSIDE or tool_class == "unknown":
                    outside.add(tool_class)
                if tool_class in _CHANGES or tool_class == "unknown":
                    written += [text for text in given.get(call, []) if "\n" not in text]
            elif kind == "tool_result":
                said = _message(system, project, event)
                started = open_steps.pop(call, None)
                if started is not None:
                    started["saw"] = _text(said)[:TEXT_LETTERS]
            elif kind == "status" and payload.get("phase") == "setup":
                worked = str(payload.get("model") or worked)
            elif kind == "status" and payload.get("phase") == "answer":
                said = _message(system, project, event)
                answer = _text(said) or answer
                for name, texts in _arguments(said):
                    given[name] = texts
                    written += [text for text in texts if "\n" in text]
        if page["last_seq"] >= page["head_seq"] or not page["events"]:
            break
        after = page["last_seq"]
    if len(steps) > STEPS:
        raise MemoryFailure("ERR_LESSON", f"the run has {len(steps)} steps; a lesson has {STEPS}")
    return {
        "task_id": task_id,
        "goal": contract["goal"],
        "steps": [{"did": step["did"][:TEXT_LETTERS], "saw": step["saw"]} for step in steps],
        "written": list(dict.fromkeys(written)),
        "answer": answer,
        "checks": receipt["checks"],
        "run_id": run_id,
        "model_id": _teacher(worked, model_id),
        "from_outside": sorted(outside),
    }


def _teacher(worked: str, said: str | None) -> str:
    """The model of the lesson: `provider/model` from the record, or what the person says when the
    record of an older program names none."""
    if not worked:
        if not said:
            raise MemoryFailure(
                "ERR_LESSON", "the run does not say which model has worked: name it with --model"
            )
        return said
    if said and said not in (worked, worked.partition("/")[2]):
        raise MemoryFailure("ERR_LESSON", f"the run was done by {worked}, and not by {said}")
    return worked


def _message(system: Caller, project: str, event: Json) -> Json:
    """The message that an event names. A long one is kept in several pieces. Without every piece
    nobody can say what the solution was, and then nobody can see whether a skill gives it away."""
    data = bytearray()
    for handle in event["payload"].get("message") or []:
        digest = str(handle).removeprefix("evidence://")
        blob = system.call("store.get_blob", {"project_id": project, "sha256": digest})
        piece = bytes.fromhex(blob["data_hex"])
        if len(piece) != blob["total"]:
            raise MemoryFailure("ERR_LESSON", "a message of the run is longer than one piece")
        data += piece
    try:
        value = json.loads(data)
    except ValueError:
        value = None
    if not isinstance(value, dict):
        raise MemoryFailure("ERR_LESSON", "a message of the run is not kept any more")
    return value


def _parts(message: Json) -> list[Json]:
    content = message.get("content")
    return [part for part in content if isinstance(part, dict)] if isinstance(content, list) else []


def _text(message: Json) -> str:
    if isinstance(message.get("content"), str):
        return str(message["content"])
    return "".join(
        str(part.get("text", "")) for part in _parts(message) if part.get("type") == "text"
    )


def _arguments(message: Json) -> list[tuple[str, list[str]]]:
    """What the model gave to each tool: the name of the call and every text in its arguments, also
    in the lists and the objects in them. An edit of several places is such a list. A single word,
    such as a path or a digest, is no text."""
    return [
        (str(part.get("id")), _values(part.get("arguments")))
        for part in _parts(message)
        if part.get("type") == "toolCall"
    ]


def _values(value: Any) -> list[str]:
    if isinstance(value, str):
        return [value] if len(value.split()) > 1 else []
    items = value.values() if isinstance(value, dict) else value if isinstance(value, list) else ()
    return [text for item in items for text in _values(item)]
