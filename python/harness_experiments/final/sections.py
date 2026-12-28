"""The experiments of §11.6, the scenarios of §11.5 and Appendix J5, and the splits of §11.2.
Everything is read from the inputs; no result is typed here."""

from __future__ import annotations

from collections import Counter

from harness_eval.report import markdown as md

from harness_experiments.final import accounting, pilots
from harness_experiments.final.inputs import Inputs
from harness_experiments.final.registry import Scenario
from harness_experiments.final.targets import flags_of
from harness_experiments.result import Result

NOT_RUN = "not run yet"
BY_RESULT, BY_TESTS = "run on replay", "shown by tests"


def attempts(inputs: Inputs) -> str:
    """Every attempt of every stored result, arm by arm."""
    parts = [accounting.result_table(name, result) for name, result in inputs.experiments()]
    for name in pilots.WITH_TRIALS:
        if (found := inputs.pilots.get(name)) is not None:
            parts.append(pilots.accounting(found))
    parts.append(accounting.record_table(inputs.record))
    return "\n\n".join(parts)


def experiments(inputs: Inputs) -> str:
    """§11.6: each experiment with its question, how it is judged, and how it ended."""
    columns = ("Experiment", "Question", "Judged by", "Compared with", "How it ended")
    rows: list[tuple[str, ...]] = []
    for item in inputs.registry.results:
        name = item.id.upper()
        if item.id in inputs.results:
            result = inputs.results[item.id]
            measure = result.settings["measure"]["primary"]
            rows.append((name, item.answers, measure, _baseline(result), verdicts(result)))
        elif item.id == pilots.E6:
            found = inputs.pilots.get(item.id)
            state = NOT_RUN if found is None else found.state()
            judged = "the judge of a change, and the work after it"
            rows.append((name, item.answers, judged, "the harness without the change", state))
        elif item.reader == "experiment":
            rows.append((name, item.answers, md.UNKNOWN, md.UNKNOWN, NOT_RUN))
    return md.table(columns, rows)


def _baseline(result: Result) -> str:
    """The baseline in its own words, and which features it switches on (§4 rule 6). In the program
    as it is delivered every feature is off, and `packages/cli/test/flags.test.ts` checks that."""
    arms = result.role("baseline")
    flags = sorted({flag for arm in arms for flag in flags_of(result, arm)})
    what = "; ".join(str(result.settings["arms"][arm]["what"]) for arm in arms)
    on = f"with {', '.join(f'`{flag}`' for flag in flags)} on" if flags else "every feature off"
    return f"{on}: {what}"


def verdicts(result: Result) -> str:
    return "; ".join(f"`{name}`: {result.verdict(name)[0]}" for name in result.role("candidate"))


def scenarios(inputs: Inputs) -> str:
    """Every mandatory scenario with what shows it: a part of a stored result, tests, or nothing
    yet."""
    columns = ("Scenario", "Milestone", "What has to come out", "State", "What shows it")
    rows = [
        (item.id, item.milestone, item.what, *_shown(inputs, item))
        for item in inputs.registry.scenarios
    ]
    return md.table(columns, rows)


def _shown(inputs: Inputs, item: Scenario) -> tuple[str, str]:
    if item.suite is not None:
        pilot = inputs.pilots.get(item.suite)
        page = "docs/CORE-REPAIRS.md" if item.suite == pilots.CORE else "docs/PILOT.md"
        place = f"{page}, {item.id}"
        return (NOT_RUN, place) if pilot is None else (pilots.suite_state(pilot, item.id), place)
    if item.proofs:
        rows = "; ".join(
            f"{proof.row}: {', '.join(f'`{test}`' for test in proof.tests)}"
            for proof in item.proofs
        )
        return BY_TESTS, rows
    return NOT_RUN, f"expected from {str(item.chunk).replace('gate-', 'the gate of ')}"


def scenario_counts(inputs: Inputs) -> str:
    """How many scenarios are shown, in one line."""
    states = Counter(
        "tests" if item.proofs else "result" if item.suite in inputs.pilots else "open"
        for item in inputs.registry.scenarios
    )
    return (
        f"{states['result']} {BY_RESULT}, {states['tests']} {BY_TESTS}, {states['open']} {NOT_RUN}"
    )


def splits(inputs: Inputs) -> str:
    """§11.2: which split each stored number comes from, and which ones are outside the checkout."""
    columns = ("Split", "Where", "Used by this page", "State")
    names = {"dev": "Development", "frozen": "Public frozen regression"}
    rows = [
        (
            names[name],
            f"`evals/{name}`",
            f"Arena record, digest `{suite.sha256}`",
            BY_RESULT,
        )
        for name, suite in inputs.record.suites.items()
    ]
    rows += [
        _outside(inputs, "Private validation", "private"),
        _outside(inputs, "Sealed confirmation", "sealed"),
    ]
    return md.table(columns, rows)


def _outside(inputs: Inputs, name: str, check: str) -> tuple[str, str, str, str]:
    """A split that no file of the repository has. A trial of E6 makes one for itself, plays it with
    a played model, and keeps only whether it was passed."""
    found = inputs.pilots.get(pilots.E6)
    parts = {} if found is None else found.trials()
    used = [
        f"“{part['title']}”: {one['state']}"
        for part in parts.values()
        for one in part["checks"]
        if one["check"] == check and one["state"] in ("passed", "failed")
    ]
    where = "outside the checkout: `evals/generator` makes new tasks for each home"
    if not used:
        return name, where, "no", "pending"
    return name, where, f"E6, {'; '.join(used)}", f"{BY_RESULT}; for a real model it is pending"
