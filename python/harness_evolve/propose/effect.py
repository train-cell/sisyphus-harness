"""A change that nobody could notice costs a trial and saves nothing (plan §10.5). It is not tried.

Only what is sure is left out. Where nobody can say it, the trial has to show it.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Final

from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import Case
from harness_evolve.propose.operators import ALLOWANCE, Draft, Say, tokens_in
from harness_evolve.propose.part import EDITED, POLICY, RULE, SKILL, listed, of_model, part_of
from harness_evolve.propose.standing import rows_of, standing_of, switches_id
from harness_evolve.switches import FITTING, is_on

# The lines that corrections of the person have taught (`packages/runtime/src/learning/shelf.ts`).
LEARNED: Final = "rule.learned-"
_HEADER: Final = re.compile(r"\A---\n.*?\n---\n", re.DOTALL)

_ALL_FIT: Final[Say] = (
    "The learned rules need at most {tokens} tokens, so more room for them changes nothing.",
    "Οι κανόνες που έχουν μαθευτεί χρειάζονται το πολύ {tokens} tokens, οπότε περισσότερος χώρος "
    "δεν αλλάζει τίποτα.",
)
_NOBODY_LOOKS: Final[Say] = (
    f"Skills are not looked for ({FITTING} is off), so other words in one change nothing.",
    f"Δεν γίνεται αναζήτηση για skills (το {FITTING} είναι κλειστό), οπότε άλλα λόγια σε ένα skill "
    "δεν αλλάζουν τίποτα.",
)


def why_useless(system: KernelClient, app_home: Path, case: Case, draft: Draft) -> str | None:
    """Why the change can have no effect, or nothing when it can have one."""
    is_greek = case.language == "el"
    if draft.part.kind == SKILL:
        is_used = _are_looked_for(system, app_home, case.model_id)
        return None if is_used else _NOBODY_LOOKS[is_greek]
    if draft.part.kind != POLICY or not draft.is_only_about(ALLOWANCE):
        return None
    needed = _tokens_of_rules(system, app_home, case.model_id)
    room = json.loads(draft.part.text)[ALLOWANCE]
    if needed is None or needed > room:
        return None
    return _ALL_FIT[is_greek].format(tokens=needed)


def _are_looked_for(system: KernelClient, app_home: Path, model_id: str | None) -> bool:
    if model_id is None:
        return is_on(system, FITTING)
    try:
        measured = part_of(system, app_home, switches_id(model_id), POLICY).files
        return FITTING in standing_of(rows_of(system), measured, model_id).now
    except EvolveFailure:
        # intentionally ignored: a person has written in the measured switches, or they cannot be
        # read. Nobody can say it then, so the trial has to show it.
        return True


def _tokens_of_rules(system: KernelClient, app_home: Path, model_id: str | None) -> int | None:
    """At most so many tokens have all learned lines together that this model can get. One project
    gets fewer, because it has only its own corrections."""
    own = f"rule.for-{of_model(model_id)}"
    tokens = 0
    for artifact_id, sha256 in listed(system):
        if sha256 is None or not (artifact_id == own or artifact_id.startswith(LEARNED)):
            continue
        try:
            text = part_of(system, app_home, artifact_id, RULE).text
        except EvolveFailure as problem:
            if problem.code != EDITED:
                raise
            # intentionally ignored: a person has written in this file, and nobody here counts it.
            return None
        lines = _HEADER.sub("", text).splitlines()
        tokens += sum(tokens_in(line) for line in lines if line.strip())
    return tokens
