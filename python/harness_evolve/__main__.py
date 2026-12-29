"""`python -m harness_evolve`: what the engine has seen and what it proposes, as JSON (plan §10.1).

observe    reads the runs that have ended since the last time
cases      says what fails again and again
rank       says in which order the cases get their turn, and what a change would pay
reproduce  tries the examples of one case with an arm of the arena
propose    shows the case again and proposes one change for it. Nothing in use changes
core       shows the case again and lets an author write a change of the program itself, with its
           tests first. Nothing of the program changes
night      does the next right thing by itself: a proof that was stopped, a proposal that waits, or
           the first weakness for which a change is known
prove      tries a proposed change as the gate asks for it, and says what the gate has decided
bundle     says where the folder with an accepted change of the program is, and whether it still
           belongs to the program of now. You merge it, and nothing here does
learned    makes proposals of the lessons that a person has taught and that wait
flags      tries which switches of the program help a model, and proposes them together
rollout    asks for the next step of every accepted change: shadow, canary, in use, or back
drift      compares all live parts together with the last good state, when the kernel says it is due
radar      reads the public release feeds that are due today, and keeps idea cards of their news
ideas      shows the idea cards. They are text of strangers, and nothing in them is ever run
no-idea    closes a card with your reason, so that the idea does not come again
skills     one look of the curator at the skills that nobody uses
notes      proposes to the person what the notes say twice. Both write what came of it down, below
           the night that `--night` names
homeostasis  the 30-day account of each plugin, and what the rules decide (`accounts`, `review`)
overlay      the local branch with the person's own changes (`status`, `begin`, `take`, `drop`)

Every switch is off until the owner switches it on, and then nothing is asked of the kernel.
After Ctrl-C, SIGTERM or SIGHUP the arm is ended too, the exit code is 130, and the same command
goes on where it was.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections.abc import Sequence
from dataclasses import asdict
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.errors import ArenaError
from harness_eval.core.errors import CoreError
from harness_eval.usage import PriceTable, load_prices
from harness_memory.long_command import begin
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import SystemClock
from harness_evolve.core.author import from_file
from harness_evolve.core.bundle import kind_of, state_of
from harness_evolve.core.bundle import write as write_bundle
from harness_evolve.core.pipeline import CORE, CorePipeline
from harness_evolve.core.tried import CoreTried
from harness_evolve.economics.amounts import Measure
from harness_evolve.errors import EvolveFailure
from harness_evolve.flaglab import Budget, Lab
from harness_evolve.homeostasis.cli import main as homeostasis_main
from harness_evolve.night import NO_HANDS, Night, hands_in
from harness_evolve.night.curate import (
    NOTES,
    SKILLS,
    look_at_skills,
    tell_missing,
    tidy_notes,
)
from harness_evolve.observe import Case, Observer, Reproduction, open_cases, reproduce
from harness_evolve.observe.cases import CHANGE
from harness_evolve.propose import (
    CommandWriter,
    Model,
    NoProposal,
    Proposal,
    Proposer,
    Writer,
    propose_learned,
    rank,
)
from harness_evolve.prove import CommandCritic, Prover, Tried
from harness_evolve.prove.arm import PLACE
from harness_evolve.radar.cards import list_cards
from harness_evolve.radar.http import NetworkTransport
from harness_evolve.radar.schedule import Radar
from harness_evolve.radar.sources import FEEDS, production_policy
from harness_evolve.radar.text import LANGUAGES, render_list
from harness_evolve.radar.trial import close, new_card, now_tested, settle
from harness_evolve.rollout import Drift, Way
from harness_evolve.suites import OPEN_SUITE, ROOT

# These let others work in the arena.
TRIES: Final = ("reproduce", "propose", "core", "prove", "drift", "flags")
NIGHT: Final = "night"
# What the curator does in a night. Each writes what came of it below the name of the night.
OF_THE_CURATOR: Final = {SKILLS: look_at_skills, NOTES: tidy_notes}
OF_WHICH_NIGHT: Final = "the day it belongs to, as 2026-12-27"
OF_A_CASE: Final = ("reproduce", "propose", "core")
# The program changes its own code only in a checkout of it, so these need one. Without it, they
# say so before the kernel is asked, and not after a whole reproduction (M8.1-R38).
OWN_CODE: Final = ("core", "bundle")
# It works on the branches of the checkout, with tools of the project itself (`scripts/`). An
# installed program has neither, so nothing of it may be loaded before that is known.
OVERLAY: Final = "overlay"
NO_CHECKOUT: Final = (
    "this program has no git checkout beside its code, so it cannot change its own code: "
    "`core`, `bundle`, `overlay` and `prove` of a change of the program need a checkout of it "
    "(docs/guides/INSTALL.md says how)"
)


def checkout_missing(root: Path) -> bool:
    """An installed program has no `.git` beside its code. A checkout has one, a worktree too."""
    return not (root / ".git").exists()


def _options(arguments: list[str] | None) -> argparse.Namespace:
    options = argparse.ArgumentParser(prog="harness_evolve", description=__doc__)
    commands = options.add_subparsers(dest="command", required=True)
    others = ("observe", "cases", "rank", "learned", "rollout", "bundle")
    of_the_radar = ("radar", "ideas", "no-idea")
    for name in (*others, *of_the_radar, *OF_THE_CURATOR, *TRIES):
        command = commands.add_parser(name)
        command.add_argument("--app-home", type=Path, required=True)
        if name == "prove":
            command.add_argument("--candidate", required=True)
            command.add_argument(
                "--critic",
                type=Path,
                help="a program, as a JSON list of words, that lets a model look for a reason "
                "against the change. Without one the change waits, and no unseen task is used up",
            )
        elif name == "bundle":
            command.add_argument("--candidate", required=True)
        elif name in OF_THE_CURATOR:
            command.add_argument("--night", required=True, help=OF_WHICH_NIGHT)
        elif name == "observe":
            # Only the night tells the person in the morning what was missing.
            command.add_argument("--night", help=OF_WHICH_NIGHT)
        elif name in OF_A_CASE:
            command.add_argument("--case", required=True)
        elif name == "ideas":
            command.add_argument("--lang", choices=LANGUAGES, help="as text, and not as JSON")
        elif name == "no-idea":
            command.add_argument("--idea", required=True)
            command.add_argument("--reason", required=True)
        if name in TRIES:
            command.add_argument(
                "--arm",
                type=Path,
                required=True,
                help="one arm, as JSON. For `prove`, `drift` and `flags` {part} in its command is "
                "a folder that has the files of each part below the name of the part. With a "
                "change of the program it is a whole checkout of the program",
            )
            command.add_argument("--allow-live", action="store_true", help="it is a real model")
            command.add_argument("--prices", type=Path)
        if name == "flags":
            _of_the_lab(command)
        if name == "core":
            command.add_argument(
                "--path",
                action="append",
                required=True,
                help="the code that the change is about, from the top of the checkout: a file or "
                "a whole folder. Can be given more than once",
            )
            command.add_argument(
                "--author",
                type=Path,
                required=True,
                help="the program that writes, as JSON: command, provider_id, model_id, version, "
                "quantization, and most_tokens and most_usd, the most that both steps may use",
            )
        if name == "propose":
            command.add_argument("--artifact", help="it has to be a change of this part")
            command.add_argument(
                "--idea",
                help="the idea card that made you ask. The change still comes from the case",
            )
            command.add_argument(
                "--writer",
                type=Path,
                help="a program that a model answers in, as JSON: command, provider_id, model_id, "
                "version, quantization, and most_usd, the most that an answer costs. It is asked "
                "when the fixed rules have nothing left",
            )
    _of_the_night(commands.add_parser(NIGHT))
    return options.parse_args(arguments)


def _of_the_night(command: argparse.ArgumentParser) -> None:
    command.add_argument("--app-home", type=Path, required=True)
    command.add_argument("--night", required=True, help=OF_WHICH_NIGHT)
    command.add_argument(
        "--hands",
        type=Path,
        help="with what to work, as JSON: `hands`, each with `model`, `arm`, `server`, `critic` "
        "and `prices`, and `without`, why there are not more of them",
    )
    command.add_argument("--look", action="store_true", help="only say whether there is a task")
    command.add_argument(
        "--candidate", help="only the trial of this change, because a person wants it now"
    )
    command.add_argument("--text", choices=LANGUAGES, help="a sentence, and not JSON")


def _of_the_lab(command: argparse.ArgumentParser) -> None:
    command.add_argument("--suite", type=Path, default=OPEN_SUITE, help="the tasks to try it on")
    command.add_argument("--tokens", type=int, default=10_000_000, help="the most for the search")
    command.add_argument("--minutes", type=float, default=480.0, help="the most for the search")
    command.add_argument("--dollars", type=float, help="the most, for a model that costs money")
    command.add_argument("--only", default="", help="these switches, with commas between them")
    command.add_argument("--seed", type=int, default=0, help="another order of the switches")
    command.add_argument("--report-only", action="store_true", help="propose nothing")
    command.add_argument("--language", choices=("en", "el"), default="en")
    command.add_argument("--text", action="store_true", help="for a person, and not as JSON")


def main(arguments: list[str] | None = None) -> int:
    words = sys.argv[1:] if arguments is None else arguments
    if words[:1] == ["homeostasis"]:
        return homeostasis_main(words[1:])
    if words[:1] == [OVERLAY]:
        return _overlay(words[1:])
    given = _options(arguments)
    try:
        if given.command in OWN_CODE and checkout_missing(ROOT):
            raise EvolveFailure("ERR_NO_CHECKOUT", NO_CHECKOUT)
        with KernelClient.connect(given.app_home, "system") as system:
            found = _found(system, given)
    except (ArenaError, CoreError, EvolveFailure, KernelError) as failure:
        print(f"evolve: {failure.code}: {failure.message}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as problem:
        print(f"evolve: {problem}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("evolve: stopped; the same command goes on where it was", file=sys.stderr)
        return 130
    is_text = isinstance(found, str)
    print(found if is_text else json.dumps(found, ensure_ascii=False, default=_plain))
    return 0


def _overlay(words: list[str]) -> int:
    if checkout_missing(ROOT):
        print(f"evolve: ERR_NO_CHECKOUT: {NO_CHECKOUT}", file=sys.stderr)
        return 1
    from harness_evolve.overlay.cli import main as overlay_main

    return overlay_main(words)


def _plain(value: object) -> object:
    return value.number if isinstance(value, Measure) else str(value)


def _found(system: KernelClient, given: argparse.Namespace) -> object:
    clock = SystemClock()
    if given.command == "observe":
        look = asdict(Observer(system, clock).look())
        if given.night is not None:
            tell_missing(system, given.app_home, clock, given.night)
        return look
    if given.command == "learned":
        found = propose_learned(Proposer(system, given.app_home, clock), system, given.app_home)
        return [{"artifact_id": artifact_id, **_said(made)} for artifact_id, made in found]
    if given.command == "prove":
        return _proved(system, given)
    if given.command == "bundle":
        place = write_bundle(system, given.app_home, given.candidate)
        return {"place": str(place), **state_of(system, given.app_home, given.candidate)}
    if given.command == NIGHT:
        return _night(system, given)
    if given.command in OF_THE_CURATOR:
        return OF_THE_CURATOR[given.command](system, given.app_home, clock, given.night)
    if given.command == "rollout":
        return [asdict(step) for step in Way(system, given.app_home, clock).go()]
    if given.command == "drift":
        tried, prices = _tried(given)
        return Drift(system, given.app_home, clock, tried, prices=prices).check()
    if given.command == "flags":
        return _flags(system, given)
    if given.command == "radar":
        return _read_feeds(system, given.app_home, clock)
    if given.command == "ideas":
        cards = list_cards(system)
        return cards if given.lang is None else render_list(cards, given.lang)
    if given.command == "no-idea":
        return close(system, given.idea, given.reason)
    overview = open_cases(system, clock)
    if given.command == "cases":
        return asdict(overview)
    if given.command == "rank":
        return _ranked(Proposer(system, given.app_home, clock), overview.cases)
    case = next((case for case in overview.cases if case.case_id == given.case), None)
    if case is None:
        raise EvolveFailure("ERR_CASE", "no such case is open")
    if given.command == "reproduce":
        done = _shown(system, given, case)
        return {**asdict(done), "shown_by": done.shown_by}
    if given.command == "core":
        return _core(system, given, case)
    if given.idea is not None:
        new_card(system, given.idea)
    writer = None if given.writer is None else _writer(given.writer)
    # What a change cannot cure is not tried again.
    is_tried = case.next_step == CHANGE
    shown = _shown(system, given, case) if is_tried else Reproduction(case.case_id, False, None, ())
    made = Proposer(system, given.app_home, clock, writer=writer, idea_id=given.idea).propose(
        case, shown, artifact_id=given.artifact
    )
    if given.idea is not None and isinstance(made, Proposal):
        now_tested(system, given.idea, case.case_id, made)
    return _said(made)


def _read_feeds(system: KernelClient, app_home: Path, clock: SystemClock) -> object:
    radar = Radar(system, app_home, clock, NetworkTransport(app_home), FEEDS, production_policy())
    ended = settle(system, Proposer(system, app_home, clock).candidates_of())
    return {**asdict(radar.run_pass()), "ended": [asdict(one) for one in ended]}


def _proved(system: KernelClient, given: argparse.Namespace) -> object:
    critic = None
    if given.critic is not None:
        words = json.loads(given.critic.read_text(encoding="utf-8"))
        if not (isinstance(words, list) and words and all(isinstance(one, str) for one in words)):
            raise EvolveFailure("ERR_CRITIC", "the file of the critic is no list of words")
        critic = CommandCritic(words)
    is_core = kind_of(system, given.candidate) == CORE
    if is_core and checkout_missing(ROOT):
        raise EvolveFailure("ERR_NO_CHECKOUT", NO_CHECKOUT)
    tried, prices = _tried(given, CoreTried if is_core else Tried)
    prover = Prover(system, given.app_home, SystemClock(), tried, critic, prices=prices)
    said = prover.prove(given.candidate)
    if is_core and said["decision"] is not None and said["decision"]["decision"] == "accept":
        said["bundle"] = str(write_bundle(system, given.app_home, given.candidate))
    return said


def _core(system: KernelClient, given: argparse.Namespace, case: Case) -> object:
    """The arm works with the program as it is now, so its checkout is this one."""
    author = from_file(_object(given.author, "ERR_AUTHOR", "names no program and no model"))
    arm = _object(given.arm, "ERR_ARM", "holds no arm; docs/guides/ARENA.md shows one")
    arm["command"] = [str(word).replace(PLACE, str(ROOT)) for word in arm.get("command", ())]
    shown = reproduce(
        system, given.app_home, case, arm, allow_live=given.allow_live, prices=given.prices
    )
    proposer = Proposer(system, given.app_home, SystemClock())
    pipeline = CorePipeline(system, given.app_home, proposer, author)
    return _said(pipeline.propose(case, shown, given.path))


def _night(system: KernelClient, given: argparse.Namespace) -> object:
    hands = NO_HANDS if given.hands is None else hands_in(given.hands)
    only = given.candidate
    progress = None if only is None else _tell_attempts
    night = Night(
        system, given.app_home, SystemClock(), given.night, hands, only=only, progress=progress
    )
    told = night.look() if given.look else night.go()
    return told if given.text is None else told["said"][given.text]


def _tell_attempts(number: int) -> None:
    """A person waits for it, and a trial takes hours."""
    print(f"evolve: attempts {number}", file=sys.stderr, flush=True)


def _flags(system: KernelClient, given: argparse.Namespace) -> object:
    tried, prices = _tried(given)
    report = Lab(
        system,
        given.app_home,
        SystemClock(),
        tried,
        Budget(given.tokens, given.minutes, given.dollars),
        prices=prices,
        suite=given.suite,
        seed=given.seed,
        only=tuple(filter(None, given.only.split(","))),
        language=given.language,
        is_only_told=given.report_only,
        progress=_tell_attempts,
    ).search()
    text = report.text(given.language)
    return text if given.text else {**report.as_json(), "said": text}


def _tried(given: argparse.Namespace, form: type[Tried] = Tried) -> tuple[Tried, PriceTable | None]:
    tried = form(_object(given.arm, "ERR_ARM", "the file holds no arm"), given.allow_live)
    return tried, None if given.prices is None else load_prices(given.prices)


def _said(made: Proposal | NoProposal) -> dict[str, Any]:
    return {"proposed": isinstance(made, Proposal), **asdict(made)}


def _shown(system: KernelClient, given: argparse.Namespace, case: Case) -> Reproduction:
    arm = _object(given.arm, "ERR_ARM", "holds no arm; docs/guides/ARENA.md shows one")
    return reproduce(
        system, given.app_home, case, arm, allow_live=given.allow_live, prices=given.prices
    )


def _ranked(proposer: Proposer, cases: Sequence[Case]) -> object:
    ranked = rank([(case, proposer.worth_before(case)) for case in cases])
    return {
        "by": ranked.by,
        "cases": [
            {
                "case_id": case.case_id,
                "cause": case.cause,
                "next_step": case.next_step,
                "goes": worth.goes,
                "why": worth.why(case.language or "en"),
                **asdict(worth),
                "net": asdict(worth.net),
            }
            for case, worth in ranked.cases
        ],
    }


def _writer(path: Path) -> Writer:
    told = _object(path, "ERR_WRITER", "names no program and no model")
    try:
        command, most_usd = told.pop("command"), told.pop("most_usd", None)
        model = Model(**told)
    except (KeyError, TypeError):
        raise EvolveFailure(
            "ERR_WRITER", "wanted: command, provider_id, model_id, version"
        ) from None
    is_named = all(isinstance(one, str) and one for one in (model.model_id, model.version))
    is_command = isinstance(command, list) and all(isinstance(word, str) for word in command)
    is_price = most_usd is None or (type(most_usd) in (int, float) and 0 <= most_usd < math.inf)
    if not (is_named and is_command and command and is_price):
        raise EvolveFailure("ERR_WRITER", "a word of the program or of the model is missing")
    return CommandWriter(command, model, most_usd=most_usd)


def _object(path: Path, code: str, why: str) -> dict[str, Any]:
    try:
        found = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as problem:
        raise EvolveFailure(code, f"{path} cannot be read: {problem}") from None
    if not isinstance(found, dict):
        raise EvolveFailure(code, f"{path} {why}")
    return found


if __name__ == "__main__":
    begin("harness_evolve", (*TRIES, NIGHT), main)
