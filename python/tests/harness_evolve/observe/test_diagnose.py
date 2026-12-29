"""The one main cause of a task that failed (plan §10.1 step 2, H10): rules over codes."""

from __future__ import annotations

import re
import subprocess
from collections.abc import Iterable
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
    unread_in,
)
from harness_evolve.observe.record import Check, Counted, Step

ROOT = Path(__file__).resolve().parents[4]
# Somebody has looked at these codes: they say nothing about a cause.
SAY_NOTHING = {
    # The answer of the model was no use as a whole. The run counts such answers by themselves.
    *("ERR_ANSWER_EMPTY", "ERR_ANSWER_LENGTH", "ERR_ANSWER_TOO_LARGE", "ERR_CALLS_TOO_MANY"),
    *("ERR_CALL_CUT", "ERR_CALL_ID_DUPLICATE", "ERR_CALL_ID_MISSING", "ERR_CALL_MIXED"),
    "ERR_ANSWER_REFUSED",
    *("ERR_ARGUMENTS_NOT_OBJECT", "ERR_JSON_DEPTH", "ERR_JSON_DUPLICATE_KEY", "ERR_JSON_NUMBER"),
    *("ERR_JSON_SIZE", "ERR_JSON_SYNTAX", "ERR_JSON_UNICODE"),
    # A command of the project or a server of somebody else did not do what was asked.
    *("ERR_EXIT_CODE", "ERR_COMMAND_KILLED", "ERR_OUTPUT_LIMIT", "ERR_NOT_STOPPED"),
    *("ERR_MCP_CLOSED", "ERR_MCP_LOST", "ERR_MCP_REDIRECT", "ERR_MCP_REFUSED", "ERR_MCP_RESULT"),
    *("ERR_MCP_SETTINGS", "ERR_MCP_START", "ERR_MCP_TOOL"),
    # Something was too large, took too long, was stopped or changed meanwhile. The client says
    # ERR_ABORTED, and the tools make ERR_TOOL_STOPPED of it.
    *("ERR_TOOL_FAILED", "ERR_TOOL_STOPPED", "ERR_TOOL_TIMEOUT", "ERR_TOOL_TOO_LARGE"),
    *("ERR_ABORTED",),
    *("ERR_EDIT_TOO_LARGE", "ERR_FILE_TOO_LARGE", "ERR_SCRIPT_MEMORY", "ERR_CODE_STOPPED"),
    # A document with too much text or that takes too long, and a picture of another kind.
    *("ERR_DOCUMENT_TIME", "ERR_DOCUMENT_TOO_LARGE", "ERR_PICTURE"),
    *("ERR_RUN_STOPPED", "ERR_HELD_FOR_MESSAGE", "ERR_PATH_CHANGED", "ERR_COMMAND_CONFLICT"),
    # The computer, the disk, the vault or a file that a person has written.
    *("ERR_EDIT_IO", "ERR_EDIT_ENCODING", "ERR_FILE_UNREADABLE", "ERR_FILE_UNWRITABLE"),
    *("ERR_SANDBOX_SPEC", "ERR_SANDBOX_TEARDOWN", "ERR_SANDBOX_UNAVAILABLE", "ERR_VAULT_LOCKED"),
    *("ERR_SECRET_INVALID", "ERR_SECRET_MISSING", "ERR_SECRET_STORE", "ERR_TOO_MANY_TRIES"),
    # A key or a sign-in that only the person can give, and a harness that the person has paused.
    *("ERR_SECRET_COMMAND", "ERR_MCP_KEY", "ERR_MCP_SIGN_IN", "ERR_SIGN_IN_NEEDED", "ERR_PAUSED"),
    *("ERR_SETTINGS_INVALID", "ERR_FLAG_VALUE", "ERR_RULES_EXAMPLE", "ERR_RULES_INVALID"),
    *("ERR_SKILL_HEAD", "ERR_TOOL_NAME_TAKEN", "ERR_INVALID_INPUT"),
    # A page of somebody else did not open, or the browser of this computer is not there or ended.
    *("ERR_BROWSER_PAGE", "ERR_BROWSER_LATE", "ERR_BROWSER_PICTURE", "ERR_BROWSER_GONE"),
    *("ERR_BROWSER_MISSING", "ERR_BROWSER_START"),
    # The same for a page as text and for the search service of the person. A site chooses what it
    # answers, so no answer of a site is a reason to change the harness.
    *("ERR_WEB_MOVED", "ERR_WEB_GONE", "ERR_WEB_LATE", "ERR_WEB_STATUS", "ERR_WEB_KIND"),
    "ERR_WEB_SEARCH",
    # Why a place of the owner, or a command for one, is refused. No call ends with one of these:
    # they stand in the words of ERR_INVALID_INPUT.
    *("ERR_COMMAND", "ERR_CONTROL", "ERR_FOLDER", "ERR_HIDDEN_CHARACTER", "ERR_ENV", "ERR_IMAGE"),
    *("ERR_HOST_KEY", "ERR_KEY", "ERR_MOUNT_PATH", "ERR_MOUNT_ROOT", "ERR_NAME", "ERR_PROGRAM"),
    *("ERR_REMOTE_PATH", "ERR_SAME_NAME", "ERR_SHAPE", "ERR_SIGN", "ERR_USER", "ERR_USER_ROOT"),
    # What was approved is no longer what would run. The person is asked again.
    *("ERR_APPROVAL_DRIFT", "ERR_APPROVAL_TAMPERED"),
    # The index knows no such name. Whoever asks can have guessed it.
    "ERR_CODE_UNKNOWN",
    # The memory is not set up here. No rule and no new part puts it there.
    "ERR_UNAVAILABLE",
    # The helper had no answer. Its own run has failed, and that one says why.
    "ERR_HELPER",
    # A note that a person has written, moved, saved or decided about meanwhile, or a vault that is
    # full or in use.
    *("ERR_NOTE_BUSY", "ERR_NOTE_CHANGED", "ERR_NOTE_EXISTS", "ERR_NOTE_FILE", "ERR_NOTE_GONE"),
    *("ERR_NOTE_HEADER", "ERR_NOTE_PATH", "ERR_NOTE_TWICE", "ERR_VAULT_FULL", "ERR_LOCKED"),
    "ERR_INVALID_TRANSITION",
}
# These ends leave the question open, and the steps and the answers of the run say more.
OPEN_ENDS = {
    *("repeated_failure", "answers_refused", "check_failed", "check_missing", "work_failed"),
}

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
    asked_filters=(),
    used=None,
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
        # Ring 0 is a protection like the others.
        (ends(step("write", "ERR_RING0")), "permission_denied", "write"),
        # So is the one that keeps a secret, and what the person has marked, out of the notes.
        (ends(step("note", "ERR_HAS_SECRET")), "permission_denied", "note"),
        (ends(step("note", "ERR_NOTE_HIDDEN")), "permission_denied", "note"),
        # The words of the model were no link and no note.
        (ends(step("past", "ERR_LINK")), "wrong_tool", "past"),
        (ends(step("note", "ERR_NOTE_MEMBER")), "wrong_tool", "note"),
        # The memory was there and did not answer in time. Where there is none, nobody has failed.
        (ends(step("recall", "ERR_TIMEOUT")), "retrieval_failure", "recall"),
        (ends(step("recall", "ERR_UNAVAILABLE")), "unknown", None),
        (ends(step("helper", "ERR_HELPER")), "unknown", None),
        # The person has not said yes to the program of somebody else.
        (ends(reason="external_refused"), "permission_denied", "external_refused"),
        # That program is not ours, so nothing that it does shows a weakness of ours.
        (
            ends(step("read", "ERR_FILE_MISSING"), reason="external_no_work"),
            "unknown",
            "external_no_work",
        ),
        (ends(reason="cost_limit"), "unknown", "cost_limit"),
        # The file of rules of the person was wrong, so the refused call is no weakness.
        (
            ends(step("read", "ERR_FILE_MISSING"), reason="rules_invalid"),
            "unknown",
            "rules_invalid",
        ),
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
    # In the mode ask no check is required, and a red one ends the run all the same (D219).
    alone = replace(run, checks=checks[:2])
    assert diagnose(alone) == Diagnosis("failed_verification", "lint", "check_failed")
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


def test_a_language_that_nobody_reads_is_one_gap_for_each_kind_of_project() -> None:
    """Whoever asks and however often: the index does not read this kind of project."""
    run = ends(step("code_impact", "ERR_CODE_LANGUAGE", times=2), step("code", "ERR_CODE_LANGUAGE"))
    assert diagnose(run) == Diagnosis("capability_gap", "code_impact", "ERR_CODE_LANGUAGE")
    assert gaps_of(replace(run, project_type="go")) == ["language:go"]
    assert unread_in("language:go") == "go"
    assert gaps_of(replace(run, project_type=None)) == ["language:none"]
    for at in (None, "tool:send_fax", "code:ERR_CODE_SERVER_NONE", "go"):
        assert unread_in(at) is None


def test_a_greek_name_of_a_tool_that_is_there_is_no_gap_however_it_is_written() -> None:
    run = ends(
        step("μέτρηση_γραμμών", None),
        step("ΜΕΤΡΗΣΗ-ΓΡΑΜΜΩΝ", "ERR_TOOL_UNKNOWN"),
        step("μέτρηση_λέξεων", "ERR_TOOL_UNKNOWN"),
        step("στείλε_φαξ", "ERR_TOOL_UNKNOWN"),
    )
    assert gaps_of(run) == ["tool:μέτρηση_λέξεων", "tool:στείλε_φαξ"]


def test_no_code_has_two_causes() -> None:
    codes = [*(code for group in OF_A_STEP.values() for code in group), *SAY_NOTHING]
    assert len(codes) == len(set(codes))
    reasons = [*OF_AN_END, *OWN_FAULTS, *NOBODYS_FAULT, *LIMITS, *OPEN_ENDS]
    assert len(reasons) == len(set(reasons))
    assert set(CAUSES) == {
        *("missing_input", "wrong_project", "wrong_tool", "context_loss", "retrieval_failure"),
        *("invalid_provider_output", "failed_verification", "permission_denied", "model_limit"),
        *("capability_gap", "unknown"),
    }


def written(pattern: str, *places: str) -> set[str]:
    """What the first group of the pattern finds in the sources of the harness."""
    listed = subprocess.run(
        ["git", "ls-files", "--", *places], cwd=ROOT, capture_output=True, text=True, check=True
    )
    paths = [ROOT / name for name in listed.stdout.split()]
    assert paths, places
    return {found for path in paths for found in re.findall(pattern, path.read_text("utf-8"))}


def known_codes() -> set[str]:
    return {code for group in OF_A_STEP.values() for code in group} | SAY_NOTHING


def test_every_code_here_is_one_that_the_harness_writes() -> None:
    """A code that was renamed would make a cause silent."""
    places = ("packages/*/src/*.ts", "crates/*/src/*.rs", "python/harness_memory/*.py")
    said = written(r"\b(ERR_[A-Z0-9_]+)\b", *places) | written(r'"([a-z_]+)"', *places)
    ends_of_runs: Iterable[str] = (*OF_AN_END, *OWN_FAULTS, *NOBODYS_FAULT, *LIMITS, *OPEN_ENDS)
    assert sorted({*known_codes(), *ends_of_runs} - said) == []


def test_every_code_that_a_call_can_end_with_has_its_place_here() -> None:
    """A new code is put into a group, or among those that say nothing. Nobody forgets it."""
    said = written(
        r"\b(ERR_[A-Z0-9_]*[A-Z0-9])\b",
        "packages/tools/src/*.ts",
        "packages/mcp/src/*.ts",
        "packages/runtime/src/checks/*.ts",
        "packages/runtime/src/loop/tools.ts",
        # What the browser and the tool `web` say of themselves.
        "packages/cli/src/work/browser.ts",
        "packages/cli/src/work/web.ts",
        "crates/harness-edit/src/*.rs",
        "crates/harness-codeidx/src/*.rs",
        "crates/harness-trust/src/*.rs",
        "crates/harness-kernel/src/methods/code.rs",
        "crates/harness-kernel/src/methods/trust*.rs",
        # What `recall`, `past` and `note` pass on from the memory program.
        "python/harness_memory/worker.py",
        "python/harness_memory/vault/*.py",
        "python/harness_memory/sessions/*.py",
        "python/harness_memory/search/*.py",
    )
    assert sorted(said - known_codes()) == []


def test_every_end_of_a_run_has_its_place_here() -> None:
    said = {
        *written(r'(?:control\.end|TaskOver)\(\s*"[a-z_]+",\s*"([a-z_]+)"', "packages/*/src/*.ts"),
        *written(r'reason: "([a-z_]+)"', "packages/orchestrator/src/external/*.ts"),
        *written(r'of\(null, "([a-z_]+)"\)', "packages/runtime/src/retry/policy.ts"),
        *written(r'(?m)^  [a-z_]+: "([a-z_]+)",$', "packages/runtime/src/retry/policy.ts"),
        *written(r'return "([a-z_]+)"', "packages/runtime/src/loop/admission.ts"),
        *written(r'return "([a-z]+_limit)"', "packages/runtime/src/loop/spend.ts"),
        *written(r'"(check_[a-z]+)"', "packages/runtime/src/loop/verify.ts"),
        *written(r'"(answers_[a-z]+|repeated_[a-z]+)"', "packages/runtime/src/loop/refused.ts"),
        *written(
            r'pub const [A-Z_]+: &str = "([a-z_]+)"',
            *("crates/harness-ledger/src/runs/lost.rs", "crates/harness-ledger/src/runs/below.rs"),
        ),
    }
    assert len(said) > 30
    # Whoever stops a run has not failed.
    stopped = {"message_withdrawn", "user_cancelled"}
    known = {*OF_AN_END, *OWN_FAULTS, *NOBODYS_FAULT, *LIMITS, *OPEN_ENDS, *stopped}
    assert sorted(said - known) == []
