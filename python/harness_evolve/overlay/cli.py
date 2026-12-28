"""`python -m harness_evolve overlay COMMAND` (plan §10.8, §16.2, H12). The commands:

status  how the checkout stands. A command that was stopped is ended first.
begin   makes the branch `overlay` at the state of now, or of `--release COMMIT`.
take    puts an accepted change, which the person has said yes to, on the overlay as one commit.
drop    takes such a change out again, with a commit of its own.
update  puts another release under the overlay: `--from PATH`, a repository or a file of
        `git bundle` on this computer. The new state is tried in a folder of its own first.
back    the state before the last update.
export  a folder with changes of the overlay for the public project (`--to FOLDER`), when nothing
        private is in them. It sends nothing, and changes nothing here.
leaving looks through any FOLDER that the person wants to give away, with the same scan.

Without `--onto` a command changes nothing and says what it would do. The answer has the commit on
which the checkout stands (`onto`), and the same command with that commit does it. An update also
wants the commit of the release (`to`). The command for a
person is `overlay` in the terminal, which shows the first answer and asks before the second.

`--checkout` has no default: a program that finds the wrong folder by itself would change it.
The answer is JSON. A refusal is JSON too, with its code and the names that it is about, and the
exit code is 1; 130 when it was stopped.
"""

from __future__ import annotations

import argparse
import json
import signal
import sys
from collections.abc import Sequence
from contextlib import AbstractContextManager, nullcontext
from pathlib import Path
from typing import Final

from harness_eval.arena.errors import ArenaError
from harness_eval.core.errors import CoreError
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json
from harness_evolve.overlay.export import Leaving, export, looked_through
from harness_evolve.overlay.overlay import Overlay
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.update import Wish, back, update

_STOPS: Final = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


def main(arguments: Sequence[str]) -> int:
    given = _options(arguments)
    # What it has started ends with it, and that needs a moment.
    for number in _STOPS:
        signal.signal(number, _stops)
    try:
        with _kernel(given) as kernel:
            found = _run(Overlay(given.checkout, given.app_home, kernel, says), given)
    except (ArenaError, CoreError, EvolveFailure, KernelError) as failure:
        known = failure if isinstance(failure, Refused) else None
        told: Json = {"code": failure.code, "message": failure.message}
        # Git and the kernel say it in one sentence, and the terminal says who has said it.
        about = known.about if known else (failure.message,)
        told |= {"about": about, "more": known.more if known else {}}
        print(json.dumps(told, ensure_ascii=False))
        print(f"overlay: {failure.code}: {failure.message}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as problem:
        print(f"overlay: {problem}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        # The files are the old ones or the new ones, and the next command says which.
        print("overlay: stopped; `overlay` says how it stands", file=sys.stderr)
        return 130
    print(json.dumps(found, ensure_ascii=False))
    return 0


def _kernel(given: argparse.Namespace) -> AbstractContextManager[KernelClient | None]:
    """The way back has to work also when the new version is the reason why nothing answers."""
    try:
        return KernelClient.connect(given.app_home, "system")
    except (KernelError, OSError):
        if given.command != "back":
            raise
        return nullcontext(None)


def _stops(*_: object) -> None:
    """Once. Ctrl-C at a terminal comes to this program and to the one that has started it, and the
    word of that one may not break what is being cleaned up."""
    for number in _STOPS:
        signal.signal(number, signal.SIG_IGN)
    raise KeyboardInterrupt


def says(step: str) -> None:
    """Fails when the window is closed. That ends the checks of an update, so that no files change
    after hours with nobody there. A switch that has begun goes on."""
    print(f"overlay: {step}", file=sys.stderr, flush=True)


def _run(overlay: Overlay, given: argparse.Namespace) -> Json:
    if given.command == "begin":
        return overlay.begin(given.release, with_edits=given.with_edits, onto=given.onto)
    if given.command == "take":
        return overlay.take(given.change, given.onto)
    if given.command == "drop":
        return overlay.drop(given.change, given.onto)
    if given.command == "update":
        wish = Wish(
            given.source,
            given.below,
            given.release,
            given.keep_own_ring0,
            given.onto,
            given.to,
        )
        return update(overlay, wish)
    if given.command == "back":
        return back(overlay, given.onto)
    if given.command == "export":
        names = tuple(given.changes)
        return export(overlay, Leaving(names, given.to, given.below, given.name, given.mail))
    if given.command == "leaving":
        return looked_through(overlay, given.folder)
    return overlay.stands()


def _options(arguments: Sequence[str]) -> argparse.Namespace:
    options = argparse.ArgumentParser(prog="harness_evolve overlay", description=__doc__)
    commands = options.add_subparsers(dest="command", required=True)
    every = argparse.ArgumentParser(add_help=False)
    every.add_argument("--app-home", type=Path, required=True)
    every.add_argument("--checkout", type=Path, required=True)
    acts = argparse.ArgumentParser(add_help=False)
    acts.add_argument("--onto", metavar="COMMIT", help="do it, when the checkout stands there")
    commands.add_parser("status", parents=[every])
    begin = commands.add_parser("begin", parents=[every, acts])
    begin.add_argument("--release", metavar="COMMIT")
    begin.add_argument("--with-edits", action="store_true")
    for name in ("take", "drop"):
        commands.add_parser(name, parents=[every, acts]).add_argument("change", metavar="CHANGE")
    new = commands.add_parser("update", parents=[every, acts])
    new.add_argument("--from", dest="source", metavar="PATH", required=True)
    new.add_argument("--below", type=Path, default=Path.cwd(), help="where a relative PATH begins")
    new.add_argument("--release", metavar="NAME")
    new.add_argument("--to", metavar="COMMIT", help="the release that was shown")
    new.add_argument("--keep-own-ring0", action="store_true")
    commands.add_parser("back", parents=[every, acts])
    out = commands.add_parser("export", parents=[every])
    out.add_argument("changes", nargs="*", metavar="CHANGE", help="without one: everything")
    out.add_argument("--to", metavar="FOLDER", required=True, help="a new folder")
    out.add_argument("--below", type=Path, default=Path.cwd(), help="where a relative one begins")
    out.add_argument("--name", default="", help="who has made them, for everybody to read")
    out.add_argument("--mail", default="")
    any_folder = commands.add_parser("leaving", parents=[every])
    any_folder.add_argument("folder", type=Path, metavar="FOLDER")
    return options.parse_args(list(arguments))
