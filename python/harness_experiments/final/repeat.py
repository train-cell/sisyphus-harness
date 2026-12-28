"""How to make each stored file again (plan card M8.4: "with scripts to repeat it"). The times come
out of the stored files. A file that does not know its own time says so."""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime

from harness_eval.report import markdown as md

from harness_experiments.final.accounting import number_text
from harness_experiments.final.inputs import Inputs
from harness_experiments.final.pilots import CORE, Pilot
from harness_experiments.final.speed import PROMPT_COMMAND, SPEED_COMMANDS
from harness_experiments.pilot.summary import G1

PYTHON = ".venv/bin/python -m"
FOLDER = "<a new folder outside the checkout>"
EXPERIMENTS = (
    f"{PYTHON} harness_experiments run all --out {FOLDER}",
    f"{PYTHON} harness_experiments report --from <the same folder>",
)
PILOT = (
    f"{PYTHON} harness_experiments.pilot run all --out {FOLDER}",
    f"{PYTHON} harness_experiments.pilot report --from <the same folder>",
)
CORE_RUN = (
    f"{PYTHON} harness_experiments.core run all --out {FOLDER}",
    f"{PYTHON} harness_experiments.core report --from <the same folder>",
)
GROWTH = (PILOT[0].replace("run all", "run g1"), PILOT[1])
RECORD = (f"{PYTHON} harness_eval.report baseline --out docs/BENCHMARKS.md",)
PAGE = f"{PYTHON} harness_experiments.final build"
CHECK = f"{PYTHON} harness_experiments.final check"
NOT_KEPT = "the file does not keep it"


def table(inputs: Inputs) -> str:
    recorded = "evals/experiments/recorded"
    names = [name for name, _ in inputs.experiments()]
    rows = [
        (
            f"`{recorded}/{names[0]}.json` to `{names[-1]}.json`" if names else recorded,
            _words(EXPERIMENTS),
            _experiments(inputs),
        ),
        (f"`{recorded}/e6.json`, `suite-a.json`", _words(PILOT), _pilots(inputs)),
        (f"`{recorded}/core.json`", _words(CORE_RUN), _core(inputs)),
        (f"`{recorded}/g1.json`", _words(GROWTH), _growth(inputs)),
        ("`evals/dev/arms/recorded/`", _words(RECORD), _record(inputs)),
        ("`evals/experiments/final/speed.json`", _words(SPEED_COMMANDS), NOT_KEPT),
        ("`evals/experiments/final/prompt-size.txt`", f"`{PROMPT_COMMAND}`", NOT_KEPT),
    ]
    return md.table(("Stored file", "Commands, one after the other", "How long it took"), rows)


def _words(commands: tuple[str, ...]) -> str:
    return "<br>".join(f"`{command}`" for command in commands)


def _minutes(seconds: float) -> str:
    return f"{number_text(round(seconds / 60))} minutes"


def _between(moments: list[str]) -> float:
    """Seconds from the first moment to the last one."""
    found = sorted(datetime.fromisoformat(text) for text in moments)
    return (found[-1] - found[0]).total_seconds()


def _experiments(inputs: Inputs) -> str:
    runs = [run for _, result in inputs.experiments() for run in result.runs]
    if not runs:
        return md.UNKNOWN
    moments = [text for run in runs for text in (run.started_utc, run.finished_utc)]
    return f"{_minutes(_between(moments))} from the first attempt to the last one"


def _growth(inputs: Inputs) -> str:
    found = inputs.pilots.get(G1)
    if found is None:
        return md.UNKNOWN
    return f"{_minutes(found.parts[G1]['seconds'])}, one trial after the other"


def _pilots(inputs: Inputs) -> str:
    return _timed(pilot for pilot in inputs.pilots.values() if pilot.id not in (CORE, G1))


def _core(inputs: Inputs) -> str:
    return _timed(pilot for pilot in inputs.pilots.values() if pilot.id == CORE)


def _timed(found: Iterable[Pilot]) -> str:
    seconds = [int(part["seconds"]) for pilot in found for part in pilot.parts.values()]
    if not seconds:
        return md.UNKNOWN
    return (
        f"{_minutes(sum(seconds))} added up, and the longest story {_minutes(max(seconds))}. They "
        "run beside each other"
    )


def _record(inputs: Inputs) -> str:
    runs = inputs.record.runs
    moments = [text for run in runs for text in (run.started_utc, run.finished_utc)]
    return f"{_minutes(_between(moments))} from the first attempt to the last one"
