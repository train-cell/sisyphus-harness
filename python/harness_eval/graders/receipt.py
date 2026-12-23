"""The receipt of one grade, as the command line prints it. It is checked before it is printed."""

from __future__ import annotations

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from harness_eval.graders.model import ERROR, FAIL, PASS, CheckResult, GradeResult

Status = Literal["pass", "fail", "error"]
# The arm chooses its file names and what its program says. A receipt of many megabytes could be
# too much for a caller, and then a failed answer would look like an accident.
DETAIL_LIMIT = 4000


def verdict_of(statuses: list[str]) -> str:
    """One failed check is a failed answer, also next to a check that could not run (D16). Only
    passed checks, at least one, make a pass."""
    if FAIL in statuses:
        return FAIL
    return PASS if statuses and ERROR not in statuses else ERROR


class CheckReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    name: str = Field(min_length=1)
    status: Status
    detail: str


class GradeReceipt(BaseModel):
    """`scorer_sha256` names the grader and the task that judged; it is empty without a task.
    `isolation` is the wall around the judged code: `none` when no sandbox works on this machine,
    and null when no judged code ran."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    task_id: str = Field(min_length=1)
    verdict: Status
    checks: tuple[CheckReceipt, ...]
    scorer_sha256: str = Field(pattern=r"^([0-9a-f]{64})?$")
    isolation: Literal["macos-sandbox-exec", "linux-bwrap", "none"] | None

    @model_validator(mode="after")
    def _verdict_follows_from_the_checks(self) -> Self:
        if self.verdict != verdict_of([item.status for item in self.checks]):
            raise ValueError(f"the verdict {self.verdict} does not follow from the checks")
        return self


def _printable(text: str) -> str:
    """A file name of the arm may hold bytes that are no text."""
    return text.encode("utf-8", "backslashreplace").decode("utf-8")


def _check(item: CheckResult) -> dict[str, str]:
    detail = _printable(item.detail)
    if len(detail) > DETAIL_LIMIT:
        detail = f"{detail[:DETAIL_LIMIT]}… ({len(detail) - DETAIL_LIMIT} more characters)"
    return {"name": item.name, "status": item.status, "detail": detail}


def receipt_of(result: GradeResult) -> GradeReceipt:
    return GradeReceipt.model_validate(
        {
            "task_id": _printable(result.task_id),
            "verdict": result.verdict,
            "checks": [_check(item) for item in result.checks],
            "scorer_sha256": result.scorer_sha256,
            "isolation": result.isolation,
        }
    )
