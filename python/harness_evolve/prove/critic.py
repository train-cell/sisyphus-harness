"""Who looks for a reason against a change (plan §10.3). It is asked by a run in the kernel, and the
gate reads its answer there. Nothing that this program prints counts."""

from __future__ import annotations

import os
import secrets
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Final, Protocol

from harness_eval.arena.bounded import run_bounded
from harness_eval.arena.errors import ArenaError
from harness_eval.gate.critic import LETTERS, NEEDS_OWNER, Side, question
from harness_eval.gate.errors import GateError
from harness_eval.gate.facts import Facts
from harness_eval.gate.policy import Policy
from harness_memory.long_command import told_first

from harness_evolve.observe.record import Json

SAID_BYTES: Final = 64 * 1024
GRACE_SECONDS: Final = 10.0
NO_YES: Final = "Without a critic there is no yes, so nothing was tried."


class Critic(Protocol):
    def look(self, candidate_id: str, experiment_id: str) -> str:
        """Why there was no answer, or "" when there may be one."""
        ...


class CommandCritic:
    """A program that gets the candidate and the experiment as its last two words. Ours is
    `evolve critic` of the command line."""

    def __init__(self, command: list[str], *, seconds: float = 1200.0) -> None:
        self._command = command
        self._seconds = seconds

    def look(self, candidate_id: str, experiment_id: str) -> str:
        mark = f"critic-{secrets.token_hex(16)}"
        try:
            with told_first() as begins:
                done = run_bounded(
                    [*self._command, candidate_id, experiment_id],
                    cwd=Path.cwd(),
                    env={**os.environ, "HARNESS_CRITIC": mark},
                    deadline_s=self._seconds,
                    grace_s=min(GRACE_SECONDS, self._seconds),
                    output_limit=SAID_BYTES,
                    copy_dir=None,
                    stdin_text="",
                    mark=mark,
                    on_start=begins,
                )
        except ArenaError as problem:
            return problem.message
        if done.timed_out:
            return f"no answer in {self._seconds:g} s"
        if done.exit_code != 0:
            return done.stderr.decode("utf-8", "replace").strip()[-300:] or "it failed"
        return ""


def why_unread(
    candidate: Json,
    old: Mapping[str, bytes],
    new: Mapping[str, bytes],
    policy: Policy,
    hide: Callable[[str], str],
) -> str | None:
    """Why no critic can be asked about this change, however its trial would end. The gate itself
    makes the question here, with the rules of now. What the versions ask for and the numbers of the
    trial are not in it. Both only make it longer, so a no of now stays one. `hide` takes the stored
    secrets out, as the kernel does before a model sees a text. The kernel draws the letter of the
    new version later, and the same difference can be shorter with the other one."""
    try:
        before, after = (
            Side(
                {hide(path): hide(data.decode()) for path, data in one.items()}, (), (), None, None
            )
            for one in (old, new)
        )
    except UnicodeDecodeError:
        return f"a file of it is no text, so no critic can read it. {NO_YES}"
    facts = _known_now(candidate)
    if any(_fits(facts, before, after, letter, policy) for letter in LETTERS):
        return None
    return (
        "it is too long for the critic, whose whole question may have "
        f"{policy.critic.most_letters:,} letters. {NO_YES} A smaller change can go this way"
    )


def _fits(facts: Facts, old: Side, new: Side, new_is: str, policy: Policy) -> bool:
    try:
        question(facts, old, new, new_is, policy)
    except GateError as problem:
        if problem.code != NEEDS_OWNER:
            raise
        return False
    return True


def _known_now(candidate: Json) -> Facts:
    """What is known about a change before its trial. The question names nothing of the rest."""
    return Facts(
        candidate_id=candidate["candidate_id"],
        artifact_id=candidate["artifact_id"],
        trust_ring=candidate["trust_ring"],
        is_new=candidate["baseline_sha256"] is None,
        is_core=candidate["trust_ring"] == "ring_1",
        candidate_sha256=candidate["candidate_sha256"],
        baseline_sha256=candidate["baseline_sha256"],
        ring0=(),
        base_is_live=False,
        is_whole=False,
        way_back=False,
        asks_for=(),
        expected_fixes=(),
        authors=(),
        is_sealed=False,
        is_switched_on=False,
        conformance=None,
        registration=None,
        runs=(),
        looks=(),
        critics=(),
    )
