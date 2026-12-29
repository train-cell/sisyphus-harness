"""The contract of a new tool pack (plan §10.6, §10.7, §12): what is missing, what the pack puts
right, what it costs and how it goes away again. A pack that a person brings has the same one."""

from __future__ import annotations

import json
from collections.abc import Sequence

from harness_protocol.client import KernelClient

from harness_evolve.economics.amounts import Amount, number_of
from harness_evolve.grow import words
from harness_evolve.grow.trigger import shown
from harness_evolve.observe.cases import Case
from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import Draft, say
from harness_evolve.propose.trial import Trial
from harness_evolve.propose.words import undo
from harness_evolve.prove.ability import task_ids


def propose(
    system: KernelClient,
    case: Case,
    draft: Draft,
    trial: Trial,
    authors: list[Json],
    cost: Amount,
    *,
    weakness: str,
    shown: Sequence[tuple[str, Json]] | None = None,
) -> Json:
    """One candidate that waits for its trial. The tasks that it names are made from its own files
    (`prove.ability`), so the trial tries exactly what is promised here. `authors`: the models that
    have written it, as far as somebody knows them. `shown`: the tasks of an update, which stand
    outside of its files."""
    candidate_id, part, language = trial.candidate_id, draft.part, case.language
    economics: Json = {
        "candidate_id": candidate_id,
        "trial_cost_usd": number_of(cost.dollars),
        "trial_cost_tokens": number_of(cost.tokens),
        "trial_cost_minutes": number_of(cost.minutes),
    }
    # What an ability saves that nobody had yet, nobody knows. A guess would look like a number.
    for name in ("expected_saving_30d", "measured_saving_30d"):
        economics |= {f"{name}_{unit}": None for unit in ("usd", "tokens", "minutes")}
    wish: Json = {
        "command_id": f"{candidate_id}.propose",
        "trial_id": trial.trial_id,
        "cluster_id": case.case_id,
        "artifact_id": part.artifact_id,
        "sha256": draft.sha256,
        "baseline_sha256": part.sha256,
        "authors": authors,
        "contract": {
            "candidate_id": candidate_id,
            "mode": "organic_growth" if part.sha256 is None else "repair_optimize",
            "weakness": weakness,
            "change": draft.what,
            "expected_fixes": [
                {"task_id": task, "outcome": outcome_of(one, language)}
                for task, one in shown or task_ids(case.case_id, draft.files)
            ],
            "expected_risks": [],
            "expected_cost_delta": None,
            "expected_time_delta": None,
            "undo": undo(part, language),
        },
        "economics": economics,
    }
    kept: Json = system.call("promotion.propose", wish)
    return kept


def weakness_of(case: Case) -> str:
    if case.at is None:
        return say(words.ASKED, case.language)
    return say(words.MISSING, case.language).format(independent=case.independent, at=shown(case.at))


def outcome_of(one: Json, language: str | None) -> str:
    """What is expected of one positive case, with its answer as far as it is short."""
    said = say(words.OUTCOME, language).format(tool=one["input"]["tool"], case=one["case_id"])
    answer = json.dumps(one["answer"], ensure_ascii=False)
    return f"{said}: {answer}" if len(answer) <= 80 else said
