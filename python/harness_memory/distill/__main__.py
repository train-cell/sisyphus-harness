"""`python -m harness_memory.distill`: from a good run to a skill for a cheaper model (§9.4).

draft    writes the lesson of a run, for the person to read
approve  puts the yes of the person to a lesson that they have read, named by its digest
run      lets the author write and the students try, and prints what came of it as JSON

After Ctrl-C, SIGTERM or SIGHUP the author and the students are ended too, the exit code is 130, and
the same command goes on where it was.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import signal
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from types import FrameType
from typing import Final, NoReturn

from harness_protocol.client import KernelClient, KernelError

from harness_memory.curator import Shelf, Words
from harness_memory.curator.desk import DEFAULTS
from harness_memory.curator.shelf import Sources
from harness_memory.distill.author import CommandAuthor
from harness_memory.distill.lesson import approval_digest, draft_of_run, read_lesson
from harness_memory.distill.loop import Distilled, Limits, distill
from harness_memory.distill.purse import LimitPurse
from harness_memory.distill.trial import Student
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Json

FROM_PIPE: Final = "--arguments-from-pipe"
# Less than any pipe holds, so the write below cannot block.
MAX_HIDDEN: Final = 8000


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
    run.add_argument("--app-home", type=Path, help="compare with the skills that are there")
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
    with _shelf(given.app_home) as (shelf, words):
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
    print(json.dumps({"reached": isinstance(done, Distilled)} | asdict(done), default=str))
    return 0


@contextmanager
def _shelf(app_home: Path | None) -> Iterator[tuple[Shelf | None, Words | None]]:
    """The skills that are there already. Without a home nobody looks, and the result says so."""
    if app_home is None:
        yield None, None
        return
    with KernelClient.connect(app_home, "system") as system:
        yield Sources(app_home, DEFAULTS, system).read(), Words(system)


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


def _stop(number: int, frame: FrameType | None) -> NoReturn:
    raise KeyboardInterrupt


def _arguments() -> list[str]:
    """The arguments of this program, taken out of the list of processes.

    A student can read that list, and the arguments say where the examples with their answers are.
    So the program starts itself again and gets them through a pipe, like the arena does it.
    """
    given = sys.argv[1:]
    if given[:1] == [FROM_PIPE]:
        with os.fdopen(int(given[1]), "r", encoding="utf-8") as pipe:
            hidden: list[str] = json.load(pipe)
        return hidden
    raw = json.dumps(given).encode()
    if "run" not in given or len(raw) > MAX_HIDDEN:
        return given
    reader, writer = os.pipe()
    os.write(writer, raw)
    os.close(writer)
    os.set_inheritable(reader, True)
    command = [sys.executable, "-m", "harness_memory.distill", FROM_PIPE, str(reader)]
    os.execv(sys.executable, command)


if __name__ == "__main__":
    for number in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, _stop)
    raise SystemExit(main(_arguments()))
