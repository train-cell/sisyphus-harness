"""`python -m harness_memory.distill`: from a good run to a skill for a cheaper model (§9.4).

draft    writes the lesson of a run, for the person to read
approve  puts the yes of the person to a lesson that they have read, named by its digest
run      lets the author write and the students try, and prints what came of it as JSON. With
         `--app-home` a skill that was found waits there for the yes of the person (`learn`)

After Ctrl-C, SIGTERM or SIGHUP the author and the students are ended too, the exit code is 130, and
the same command goes on where it was.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path

from harness_protocol.client import KernelClient, KernelError

from harness_memory.curator import Shelf, Words
from harness_memory.curator.desk import DEFAULTS
from harness_memory.curator.shelf import Sources
from harness_memory.distill.author import CommandAuthor
from harness_memory.distill.hand_over import hand_over
from harness_memory.distill.lesson import approval_digest, draft_of_run, read_lesson
from harness_memory.distill.loop import Distilled, Limits, distill
from harness_memory.distill.purse import LimitPurse
from harness_memory.distill.trial import Student
from harness_memory.errors import MemoryFailure
from harness_memory.long_command import begin
from harness_memory.vault.index import Json


def _options(arguments: list[str] | None) -> argparse.Namespace:
    options = argparse.ArgumentParser(prog="harness_memory.distill", description=__doc__)
    options.add_argument("--private-word", action="append", default=[], help="a name to keep out")
    commands = options.add_subparsers(dest="command", required=True)
    draft = commands.add_parser("draft")
    draft.add_argument("--app-home", type=Path, required=True)
    draft.add_argument("--run", required=True)
    draft.add_argument("--task", required=True, help="the example that this run has solved")
    draft.add_argument("--model", help="the model that has solved it, when the run does not say")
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
    run.add_argument("--app-home", type=Path, help="where the skill waits for your yes")
    for one in (draft, approve, run):
        one.add_argument("--out", type=Path, required=True)
    return options.parse_args(arguments)


def main(arguments: list[str] | None = None) -> int:
    given = _options(arguments)
    try:
        if given.command == "draft":
            with KernelClient.connect(given.app_home, "system") as system:
                lesson = draft_of_run(system, given.run, given.task, given.model)
            _write(given.out, lesson)
            print(approval_digest(lesson))
        elif given.command == "approve":
            lesson = _read(given.draft)
            lesson["approved"] = {"by": "owner", "sha256": given.sha256}
            read_lesson(lesson, given.private_word)
            _write(given.out, lesson)
        else:
            return _run(given)
    except (MemoryFailure, KernelError) as failure:
        print(f"distill: {failure.code}: {failure.message}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as problem:
        print(f"distill: {problem}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("distill: stopped; the same command goes on where it was", file=sys.stderr)
        return 130
    return 0


def _run(given: argparse.Namespace) -> int:
    lesson = read_lesson(_read(given.lesson), given.private_word)
    student = Student(_read(given.student), allow_live=given.allow_live)
    waits: Json | None = None
    with _home(given.app_home) as (system, shelf, words):
        done = distill(
            given.out,
            lesson,
            given.suite,
            student,
            CommandAuthor(shlex.split(given.author)),
            LimitPurse(given.out.with_name(f"{given.out.name}.purse.json"), given.tokens),
            Limits(given.tokens_per_attempt, given.tokens_per_text),
            private_words=given.private_word,
            shelf=shelf,
            words=words,
        )
        if system is not None and isinstance(done, Distilled):
            waits = _handed_over(system, given)
    said = {"reached": isinstance(done, Distilled)} | asdict(done)
    print(json.dumps(said | {"waits": waits}, default=str))
    return 0


def _handed_over(system: KernelClient, given: argparse.Namespace) -> Json | None:
    """What was paid for is in the folder already, so a no of the kernel takes nothing away."""
    try:
        return hand_over(system, given.app_home, given.out)
    except KernelError as refused:
        print(
            "distill: the skill is found and it does not wait for a yes:"
            f" {refused.code}: {refused.message}. The same command hands it over later",
            file=sys.stderr,
        )
        return None


@contextmanager
def _home(
    app_home: Path | None,
) -> Iterator[tuple[KernelClient | None, Shelf | None, Words | None]]:
    """With the skills that are there already. Without a home nobody looks, and the result says
    so."""
    if app_home is None:
        yield None, None, None
        return
    with KernelClient.connect(app_home, "system") as system:
        yield system, Sources(app_home, DEFAULTS, system).read(), Words(system)


def _read(place: Path) -> Json:
    value = json.loads(place.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise MemoryFailure("ERR_DISTILL", f"{place} holds no JSON object")
    return value


def _write(place: Path, lesson: Json) -> None:
    """A lesson has the words of a run in it, so nobody else may read it."""
    with os.fdopen(os.open(place, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as file:
        os.fchmod(file.fileno(), 0o600)
        file.write(json.dumps(lesson, ensure_ascii=False, indent=1).encode())


if __name__ == "__main__":
    begin("harness_memory.distill", ["run"], main)
