"""The one main cause of a task that failed (plan §10.1 step 2, H10): rules over codes."""

from __future__ import annotations

import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from harness_evolve.observe import CAUSES, Diagnosis, Run, diagnose
from harness_evolve.observe.diagnose import (
    LIMITS,
    NOBODYS_FAULT,
    OF_A_STEP,
    OF_AN_END,
    OWN_FAULTS,
    gaps_of,
    has_failed,
)
from harness_evolve.observe.record import Check, Counted, Step

ROOT = Path(__file__).resolve().parents[4]

FAILED = Run(
    seq=1,
    run_id="run-1",
    task_id="run-1",
    went_on_as=None,
    is_helper=False,
    conversation_id="talk-1",
    project_id="project-1",
    mode="worktree",
    came_from=("user",),
    state="failed",
    state_reason="repeated_failure",
    ended_utc="2026-12-24T08:00:00.000Z",
    wall_ms=1_000,
    provider_id="local",
    model_id="small",
    task_class="bug_fix",
    language="el",
    project_type="python",
    policy=None,
    prompt_tokens=None,
    cached_tokens=None,
    completion_tokens=None,
    cost_usd=None,
    turns=3,
    compactions=0,
    repairs=0,
    checks=(),
    retries=(),
    refused_answers=(),
    steps=(),
    same_request_as=None,
    same_work_as=None,
)


def step(tool: str, code: str | None, *, is_last: bool = True, times: int = 1) -> Step:
    return Step(tool, code, times, is_last, 10, 10)


def ends(*steps: Step, reason: str = "repeated_failure", compactions: int = 0) -> Run:
    return replace(FAILED, steps=steps, state_reason=reason, compactions=compactions)


@pytest.mark.parametrize(
    ("run", "cause", "at"),
    [
        (ends(step("read", "ERR_FILE_MISSING")), "missing_input", "read"),
        (ends(step("read", "ERR_PATH_OUTSIDE")), "wrong_project", "read"),
        (ends(step("read", "ERR_PATH_OUTSIDE"), compactions=1), "context_loss", "read"),
        (ends(step("edit", "ERR_EDIT_NO_MATCH")), "wrong_tool", "edit"),
        (ends(step("evidence", "ERR_EVIDENCE_NOT_FOUND")), "retrieval_failure", "evidence"),
        (ends(step("bash", "ERR_APPROVAL_DENIED")), "permission_denied", "bash"),
        (ends(step("send_fax", "ERR_TOOL_UNKNOWN")), "capability_gap", "send_fax"),
        # A wrong name for a tool that is there.
        (ends(step("read_file", "ERR_TOOL_UNKNOWN")), "wrong_tool", "read_file"),
        (ends(step("ReadFile", "ERR_TOOL_UNKNOWN")), "wrong_tool", "ReadFile"),
        (ends(step("functions.bash", "ERR_TOOL_UNKNOWN")), "wrong_tool", "functions.bash"),
        # A name that nobody could pass on says nothing about what was missing.
        (ends(step("other", "ERR_TOOL_UNKNOWN")), "wrong_tool", "other"),
        (ends(reason="project_missing"), "missing_input", "project_missing"),
        (ends(reason="hook_denied"), "permission_denied", "hook_denied"),
        (ends(reason="context_failed"), "context_loss", "context_failed"),
        (ends(reason="answer_cut"), "invalid_provider_output", "answer_cut"),
        (ends(reason="turn_limit"), "model_limit", "turn_limit"),
        (ends(reason="provider_overloaded"), "unknown", "provider_overloaded"),
        (ends(reason="cost_limit"), "unknown", "cost_limit"),
        (ends(), "unknown", None),
        (ends(reason="a_reason_of_next_year"), "unknown", None),
        # A code that nobody has put into a group says nothing.
        (ends(step("bash", "ERR_EXIT_CODE")), "unknown", None),
        # What worked in the end was no reason to fail.
        (ends(step("read", "ERR_FILE_MISSING", is_last=False)), "unknown", None),
        # The end says more than the step before it.
        (
            ends(step("read", "ERR_FILE_MISSING"), reason="provider_quota"),
            "unknown",
            "provider_quota",
        ),
        # A missing file stands above everything that a model does because of it.
        (
            ends(step("edit", "ERR_EDIT_NO_MATCH"), step("read", "ERR_FILE_MISSING")),
            "missing_input",
            "read",
        ),
        (
            ends(step("read", "ERR_FILE_MISSING"), reason="turn_limit"),
            "missing_input",
            "read",
        ),
        (
            ends(step("edit", "ERR_EDIT_NO_MATCH"), step("bash", "ERR_DENIED")),
            "permission_denied",
            "bash",
        ),
    ],
)  # fmt: skip
def test_the_main_cause(run: Run, cause: str, at: str | None) -> None:
    found = diagnose(run)
    assert (found.cause, found.at, found.is_own_fault) == (cause, at, False)
    assert cause in CAUSES


def test_a_failed_check_names_the_kind_of_the_check() -> None:
    checks = (
        Check("build", True, "passed", 1),
        Check("lint", False, "failed", 1),
        Check("test", True, "failed", 2),
    )
    run = replace(ends(step("bash", None), reason="check_failed"), checks=checks)
    assert diagnose(run) == Diagnosis("failed_verification", "test", "check_failed")
    assert diagnose(replace(run, checks=())).at is None
    # The test cannot pass when the file that it needs was never there.
    missing = replace(run, steps=(step("read", "ERR_FILE_MISSING"),))
    assert diagnose(missing).cause == "missing_input"


def test_answers_that_nobody_could_use_are_the_providers_fault() -> None:
    refused = (Counted("ERR_TOOL_ARGUMENTS", 1), Counted("ERR_ANSWER_FORM", 4))
    run = replace(FAILED, refused_answers=refused)
    assert diagnose(run) == Diagnosis("invalid_provider_output", "answer", "ERR_ANSWER_FORM")


@pytest.mark.parametrize("reason", sorted(OWN_FAULTS))
def test_an_end_that_is_our_own_bug(reason: str) -> None:
    found = diagnose(ends(step("read", "ERR_FILE_MISSING"), reason=reason))
    assert (found.cause, found.is_own_fault) == ("unknown", True)


@pytest.mark.parametrize("code", sorted(OF_A_STEP["unknown"]))
def test_a_step_that_is_our_own_bug(code: str) -> None:
    found = diagnose(ends(step("read", code), step("edit", "ERR_EDIT_NO_MATCH")))
    assert (found.cause, found.is_own_fault) == ("unknown", True)


def test_only_a_rule_of_the_owner_makes_a_stop_a_failure() -> None:
    assert not has_failed(replace(FAILED, state="cancelled", state_reason="user_cancelled"))
    assert has_failed(replace(FAILED, state="cancelled", state_reason="hook_denied"))
    assert has_failed(replace(FAILED, state="budget_exhausted", state_reason="token_limit"))
    assert not has_failed(replace(FAILED, state="succeeded", state_reason=None))


def test_a_gap_is_told_once_by_its_signature() -> None:
    run = ends(
        step("send_fax", "ERR_TOOL_UNKNOWN", times=3),
        step("send_fax", "ERR_TOOL_UNKNOWN", is_last=False),
        step("code", "ERR_CODE_SERVER_NONE"),
        step("bash_run", "ERR_TOOL_UNKNOWN"),
    )
    assert gaps_of(run) == ["code:ERR_CODE_SERVER_NONE", "tool:send_fax"]


def test_no_code_has_two_causes() -> None:
    codes = [code for group in OF_A_STEP.values() for code in group]
    assert len(codes) == len(set(codes))
    reasons = [*OF_AN_END, *OWN_FAULTS, *NOBODYS_FAULT, *LIMITS]
    assert len(reasons) == len(set(reasons))
    assert set(CAUSES) == {
        *("missing_input", "wrong_project", "wrong_tool", "context_loss", "retrieval_failure"),
        *("invalid_provider_output", "failed_verification", "permission_denied", "model_limit"),
        *("capability_gap", "unknown"),
    }


def test_every_code_here_is_one_that_the_harness_writes() -> None:
    """A code that was renamed would make a cause silent."""
    codes = {code for group in OF_A_STEP.values() for code in group}
    wanted = codes | {*OF_AN_END, *OWN_FAULTS, *NOBODYS_FAULT, *LIMITS, "check_failed"}
    places = ("packages/*/src/*", "crates/*/src/*", "python/harness_memory")
    said = subprocess.run(
        ["git", "grep", "-howE", "|".join(sorted(wanted)), "--", *places],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    assert sorted(wanted - set(said.stdout.split())) == []
