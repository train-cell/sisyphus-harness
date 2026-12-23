"""`python -m harness_memory.distill`: from a good run to a skill for a cheaper model (§9.4).

draft    writes the lesson of a run, for the person to read
approve  puts the yes of the person to a lesson that they have read, named by its digest
run      lets the author write and the students try, and prints what came of it as JSON
"""

from __future__ import annotations

import argparse
import json
import shlex
import sys
from dataclasses import asdict
from pathlib import Path

from harness_protocol.client import KernelClient, KernelError

from harness_memory.distill.author import CommandAuthor
from harness_memory.distill.lesson import approval_digest, draft_of_run, read_lesson
from harness_memory.distill.loop import Distilled, Limits, distill
from harness_memory.distill.purse import LimitPurse
from harness_memory.distill.trial import Student
from harness_memory.errors import MemoryFailure


def _options(arguments: list[str] | None) -> argparse.Namespace:
    options = argparse.ArgumentParser(prog="harness_memory.distill", description=__doc__)
    options.add_argument("--private-word", action="append", default=[], help="a name to keep out")
    commands = options.add_subparsers(dest="command", required=True)
    draft = commands.add_parser("draft")
    draft.add_argument("--app-home", type=Path, required=True)
    draft.add_argument("--run", required=True)
    draft.add_argument("--task", required=True, help="the example that this run has solved")
    draft.add_argument("--model", required=True, help="the model that has solved it")
    approve = commands.add_parser("approve")
    approve.add_argument("--draft", type=Path, required=True)
    approve.add_argument("--sha256", required=True, help="what `draft` printed for this text")
    run = commands.add_parser("run")
    run.add_argument("--lesson", type=Path, required=True)
    run.add_argument("--suite", type=Path, required=True, help="a folder with at least 3 examples")
    run.add_argument("--student", type=Path, required=True, help="one arm of the arena, as JSON")
    run.add_argument("--author", required=True, help="the command that writes the skill")
    run.add_argument("--tokens", type=int, required=True, help="for everything together")
    run.add_argument("--tokens-per-attempt", type=int, required=True)
    run.add_argument("--tokens-per-text", type=int, required=True)
    run.add_argument("--allow-live", action="store_true", help="the student may be a real model")
    for one in (draft, approve, run):
        one.add_argument("--out", type=Path, required=True)
    return options.parse_args(arguments)


def main(arguments: list[str] | None = None) -> int:
    given = _options(arguments)
    try:
        if given.command == "draft":
            with KernelClient.connect(given.app_home, "system") as system:
                lesson = draft_of_run(system, given.run, given.task, given.model)
            given.out.write_text(json.dumps(lesson, ensure_ascii=False, indent=1), encoding="utf-8")
            print(approval_digest(lesson))
        elif given.command == "approve":
            lesson = json.loads(given.draft.read_text(encoding="utf-8"))
            lesson["approved"] = {"by": "owner", "sha256": given.sha256}
            read_lesson(lesson, given.private_word)
            given.out.write_text(json.dumps(lesson, ensure_ascii=False, indent=1), encoding="utf-8")
        else:
            return _run(given)
    except (MemoryFailure, KernelError) as failure:
        print(f"distill: {failure.code}: {failure.message}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as problem:
        print(f"distill: {problem}", file=sys.stderr)
        return 1
    return 0


def _run(given: argparse.Namespace) -> int:
    lesson = read_lesson(json.loads(given.lesson.read_text(encoding="utf-8")), given.private_word)
    arm = json.loads(given.student.read_text(encoding="utf-8"))
    done = distill(
        given.out,
        lesson,
        given.suite,
        Student(arm, allow_live=given.allow_live),
        CommandAuthor(shlex.split(given.author)),
        LimitPurse(given.out.with_name(f"{given.out.name}.purse.json"), given.tokens),
        Limits(given.tokens_per_attempt, given.tokens_per_text),
        private_words=given.private_word,
    )
    print(json.dumps({"reached": isinstance(done, Distilled)} | asdict(done), default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
