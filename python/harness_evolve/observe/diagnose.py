"""Why a task failed (plan §10.1 step 2, H10): fixed rules over codes, and no model.

Two rules stand above all others. A file that is not there is never the fault of a model. And what
nobody can tell from the codes is `unknown`, which never leads to a change.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Final

from harness_evolve.observe.record import Run, Step

MISSING_INPUT: Final = "missing_input"
WRONG_PROJECT: Final = "wrong_project"
WRONG_TOOL: Final = "wrong_tool"
CONTEXT_LOSS: Final = "context_loss"
RETRIEVAL_FAILURE: Final = "retrieval_failure"
INVALID_PROVIDER_OUTPUT: Final = "invalid_provider_output"
FAILED_VERIFICATION: Final = "failed_verification"
PERMISSION_DENIED: Final = "permission_denied"
MODEL_LIMIT: Final = "model_limit"
CAPABILITY_GAP: Final = "capability_gap"
UNKNOWN: Final = "unknown"

# The index of the code reads no file of this language.
UNREAD: Final = "ERR_CODE_LANGUAGE"
_LANGUAGE: Final = "language:"

# What a failed step says. The order of the causes is the order in which they are looked for: first
# what no change of the harness should cure, then what lies nearest to the step.
OF_A_STEP: Final[dict[str, frozenset[str]]] = {
    MISSING_INPUT: frozenset({"ERR_FILE_MISSING", "ERR_NOT_FOUND", "ERR_PROJECT_MISSING"}),
    PERMISSION_DENIED: frozenset(
        {
            *("ERR_APPROVAL_DENIED", "ERR_APPROVAL_REQUIRED", "ERR_APPROVAL_EXPIRED"),
            "ERR_NOBODY_TO_ASK",
            *("ERR_DENIED", "ERR_HOOK_DENIED", "ERR_PATH_PROTECTED", "ERR_FOLDER_UNTRUSTED"),
            *("ERR_RING0", "ERR_PATH_HARD_LINK"),
            # A secret, or a text that says #noai, does not go into the notes.
            *("ERR_HAS_SECRET", "ERR_NOTE_HIDDEN"),
            # The contract of the run does not allow a tool that is there.
            *("ERR_TOOL_UNAVAILABLE", "ERR_RING_TOO_LOW", "ERR_AWAY_REFUSED"),
            # The person has switched this server off, or gives this model no pictures.
            *("ERR_MCP_OFF", "ERR_PICTURE_UNSEEN"),
        }
    ),
    # A fault of the harness itself. It is told as `unknown`: a rule or a skill would only hide it.
    UNKNOWN: frozenset(
        {
            *("ERR_INTERNAL", "ERR_TOOL_HOST", "ERR_TOOL_PLAN", "ERR_GATE", "ERR_SCRIPT_SANDBOX"),
            # The kernel keeps no question in the form in which a tool of ours has written it.
            "ERR_CONTRACT_RULE",
            # The memory program did not understand what a tool of ours has asked it.
            *("ERR_SCHEMA_ENUM", "ERR_SCHEMA_REQUIRED", "ERR_SCHEMA_TYPE"),
            *("ERR_SCHEMA_UNKNOWN_FIELD", "ERR_LINE_TOO_LARGE", "ERR_TIME"),
        }
    ),
    WRONG_PROJECT: frozenset({"ERR_PATH_OUTSIDE"}),
    CAPABILITY_GAP: frozenset(
        {"ERR_TOOL_UNKNOWN", "ERR_CODE_SERVER_NONE", "ERR_FILE_BINARY", UNREAD}
    ),
    WRONG_TOOL: frozenset(
        {
            *("ERR_TOOL_ARGUMENTS", "ERR_TOOL_INVALID", "ERR_TOOL_NOT_LOADED", "ERR_SCRIPT"),
            *("ERR_EDIT_INVALID", "ERR_EDIT_NO_CHANGE", "ERR_EDIT_NO_MATCH", "ERR_EDIT_OVERLAP"),
            *("ERR_LINE_MISSING", "ERR_STALE_ANCHOR", "ERR_STALE_BASE", "ERR_FILE_EXISTS"),
            # It writes over a file of which it has seen a part only.
            "ERR_PART_READ",
            *("ERR_PATH_KIND", "ERR_PATH_INVALID", "ERR_CODE_QUESTION"),
            *("ERR_LINK", "ERR_NOTE_MEMBER"),
            # A server that is not there, or something that it does not offer.
            *("ERR_MCP_UNKNOWN", "ERR_MCP_UNOFFERED"),
            # It reads a page before it has opened one, or names an address where no page goes.
            *("ERR_BROWSER_NO_PAGE", "ERR_BROWSER_ADDRESS"),
            # The same for the tool `web`, or it searches where nobody has set up a service.
            *("ERR_WEB_ADDRESS", "ERR_WEB_NO_SEARCH"),
            # A commit in a form that the harness does not make, or with nothing in it.
            "ERR_COMMIT_REFUSED",
            # It has asked the person, or a stronger model, as often as one run may.
            *("ERR_ASKED_ENOUGH", "ERR_ADVISED_ENOUGH"),
            # Its words do not fit what a prepared question of a server wants.
            "ERR_MCP_WORDS",
        }
    ),
    RETRIEVAL_FAILURE: frozenset(
        {
            *("ERR_EVIDENCE_NOT_FOUND", "ERR_EVIDENCE_HANDLE", "ERR_EVIDENCE_CUT"),
            *("ERR_CODE_INDEX", "ERR_CODE_SERVER", "ERR_CODE_SERVER_ENDED"),
            *("ERR_CODE_SERVER_SLOW", "ERR_MEMORY_PROGRAM", "ERR_EMBEDDER", "ERR_SKILL_GONE"),
            # The memory program did not answer in time.
            "ERR_TIMEOUT",
            # The program that reads documents did not start, or gave no answer.
            "ERR_DOCUMENT_PROGRAM",
        }
    ),
}
CAUSES: Final[tuple[str, ...]] = (
    *OF_A_STEP,
    CONTEXT_LOSS,
    INVALID_PROVIDER_OUTPUT,
    FAILED_VERIFICATION,
    MODEL_LIMIT,
)

# Ends that say by themselves what happened. What went wrong before them did not end the task.
OF_AN_END: Final[dict[str, str]] = {
    "project_missing": MISSING_INPUT,
    "hook_denied": PERMISSION_DENIED,
    "provider_not_allowed": PERMISSION_DENIED,
    # The rules or the person have refused one call after the other.
    "calls_refused": PERMISSION_DENIED,
    # Nobody has said yes to the program of somebody else.
    "external_refused": PERMISSION_DENIED,
    "context_failed": CONTEXT_LOSS,
    "answer_cut": INVALID_PROVIDER_OUTPUT,
    "answer_too_large": INVALID_PROVIDER_OUTPUT,
}
OWN_FAULTS: Final = frozenset({"effect_unknown", "script_failed", "worker_lost", "crashed"})
# The provider was away or refused, a price is not known, the person had set a limit, somebody has
# closed what a lost worker had left, or a program that is not ours has not done its part.
NOBODYS_FAULT: Final = frozenset(
    {
        *("provider_rate_limit", "provider_overloaded", "provider_error", "provider_timeout"),
        *("provider_unreachable", "provider_stopped", "provider_quota", "provider_refused"),
        *("model_unknown", "cost_unknown", "cost_limit", "budget_limit", "deadline"),
        *("above_ended", "closed_by_reconcile"),
        # The person has written a file of rules that the kernel does not take.
        "rules_invalid",
        *("external_cut", "external_ended", "external_no_work", "external_not_found"),
        *("external_sign_in", "external_changed_checks"),
    }
)
# Limits that a run has by itself. Whoever reaches one was not getting anywhere.
LIMITS: Final = frozenset({"turn_limit", "token_limit", "time_limit"})

# The tools that are always there.
AT_HAND: Final = ("read", "edit", "write", "bash", "code", "tool_search")
# Words that say nothing about what a tool does: `read_file` is a wrong name for `read`.
FILLERS: Final = frozenset({"file", "files", "tool", "tools", "functions", "run", "the"})


@dataclass(frozen=True, slots=True)
class Diagnosis:
    cause: str
    # Where it went wrong: a tool, a kind of check or the reason of the end.
    at: str | None = None
    code: str | None = None
    # The harness itself broke. That is a bug to be repaired, and no weakness to be trained away.
    is_own_fault: bool = False


def has_failed(run: Run) -> bool:
    """A run that a person stopped has not failed. One that a rule of the owner stopped has."""
    if run.state == "cancelled":
        return run.state_reason == "hook_denied"
    return run.state != "succeeded"


def diagnose(run: Run) -> Diagnosis:
    """The one main cause of a run that has failed."""
    end = run.state_reason
    if end in OF_AN_END:
        return Diagnosis(OF_AN_END[end], end, end)
    if end in OWN_FAULTS:
        return Diagnosis(UNKNOWN, end, end, is_own_fault=True)
    if end in NOBODYS_FAULT:
        return Diagnosis(UNKNOWN, end, end)
    # What worked in the end was no reason to fail.
    open_steps = [(step, cause_of(step, run)) for step in run.steps if step.is_last and step.code]
    for wanted in OF_A_STEP:
        for step, cause in open_steps:
            if cause == wanted or (wanted == WRONG_PROJECT and cause == CONTEXT_LOSS):
                is_own_fault = cause == UNKNOWN
                return Diagnosis(cause, step.tool, step.code, is_own_fault=is_own_fault)
    if end == "check_failed":
        red = [check for check in run.checks if check.outcome == "failed"]
        # One that had to pass says more than one that could have been left out.
        failed = sorted(red, key=lambda check: not check.is_required)
        return Diagnosis(FAILED_VERIFICATION, failed[0].kind if failed else None, end)
    if run.refused_answers:
        most = max(run.refused_answers, key=lambda answer: answer.times)
        return Diagnosis(INVALID_PROVIDER_OUTPUT, "answer", most.code)
    if end in LIMITS:
        return Diagnosis(MODEL_LIMIT, end, end)
    return Diagnosis(UNKNOWN, None, end)


def cause_of(step: Step, run: Run) -> str | None:
    """What the code of one step says. None when it says nothing about a cause."""
    if step.code is None:
        return None
    cause = next((cause for cause, codes in OF_A_STEP.items() if step.code in codes), None)
    if cause == WRONG_PROJECT and run.compactions:
        # It knew the place until its conversation was made shorter.
        return CONTEXT_LOSS
    if cause == CAPABILITY_GAP and gap_in(step, run) is None:
        return WRONG_TOOL
    return cause


def gap_in(step: Step, run: Run) -> str | None:
    """The signature of the ability that was missing, or None when this step shows no gap."""
    if step.code not in OF_A_STEP[CAPABILITY_GAP] or step.tool == "other":
        return None
    if step.code == UNREAD:
        # No name and no ending of a file is kept of a run, but the kind of its project is.
        return f"{_LANGUAGE}{run.project_type or 'none'}"
    if step.code != "ERR_TOOL_UNKNOWN":
        return f"{step.tool}:{step.code}"
    there = {*AT_HAND, *(other.tool for other in run.steps if other.code is None)}
    # A tool that is there, called by another name, is no missing ability.
    if _meaning(step.tool) in {_meaning(name) for name in there}:
        return None
    return f"tool:{step.tool}"


def unread_in(gap: str | None) -> str | None:
    """The kind of project whose language nobody reads. None for every other gap."""
    is_one = gap is not None and gap.startswith(_LANGUAGE)
    return gap.removeprefix(_LANGUAGE) if gap is not None and is_one else None


def _meaning(name: str) -> tuple[str, ...]:
    # Without its accents a Greek name is the same name. `sendFax` has two words.
    marks = (one for one in unicodedata.normalize("NFD", name) if not unicodedata.combining(one))
    words = re.findall(r"[a-z]+|[A-Z][a-z]*|[0-9]+|[^\W0-9_A-Za-z]+", "".join(marks))
    return tuple(sorted({word.casefold() for word in words} - FILLERS))


def gaps_of(run: Run) -> Iterable[str]:
    """Every ability that the run looked for and did not find, also when it succeeded without it."""
    return sorted({gap for step in run.steps if (gap := gap_in(step, run)) is not None})
