"""What the report says and does not say (plan §0, §11.3, §11.4)."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import replace

import pytest
from harness_eval.report.recorded import EARLIER, MAIN, Record, RecordedAttempt, load, record_digest
from harness_eval.report.text import MARK, render, wrong_verdicts
from tests.harness_eval.report.report_kit import REPORT, STORED

Change = Callable[[RecordedAttempt], RecordedAttempt]


@pytest.fixture(scope="module")
def record() -> Record:
    return load(STORED)


def changed(record: Record, change: Change) -> Record:
    """The record of a run in which the attempts of the main part were different."""
    runs = tuple(
        replace(run, attempts=tuple(map(change, run.attempts))) if run.part == MAIN else run
        for run in record.runs
    )
    return replace(record, runs=runs)


def paragraphs(text: str) -> list[str]:
    return text.split("\n\n")


def test_the_first_lines_say_what_a_replay_proves(record: Record) -> None:
    title, comment, first, wall = paragraphs(REPORT.read_text(encoding="utf-8"))[:4]
    assert title == "# Benchmarks"
    assert "Do not edit" in comment
    said = "Replay results. They prove the measuring tools, not the quality of any model."
    assert first.replace("**", "").startswith(said)
    assert "`answers.toml`" in first
    assert "test arms of the measuring tool and no candidates" in first
    assert wall.startswith("The wall around the judged code (`isolation`): `")


def test_the_first_part_names_the_page_that_brings_all_results_together() -> None:
    """Who comes here first finds the experiments and the speeds as well (plan card M8.4)."""
    head = REPORT.read_text(encoding="utf-8").split("\n## ")[0]
    links = re.findall(r"\]\(([^)]+)\)", paragraphs(head.strip())[-1])
    assert links == ["FINAL-REPORT.md"]
    assert (REPORT.parent / links[0]).is_file()


def test_no_result_is_called_live() -> None:
    text = REPORT.read_text(encoding="utf-8")
    assert "verified-live" not in text
    assert "Every result is `tested-isolated`" in text
    live = text[text.index("## Live results") : text.index("## Repeat it")]
    rows = [line for line in live.splitlines() if line.startswith("| ")][2:]
    assert len(rows) == 3
    for row in rows:
        what, state, needs = (cell.strip() for cell in row.strip("|").split(" | "))
        assert what and needs
        assert state == "pending"


def test_code_that_ran_without_a_wall_is_named_at_the_top(record: Record) -> None:
    def bare(item: RecordedAttempt) -> RecordedAttempt:
        return replace(item, isolation=item.isolation and "none")

    text = render(changed(record, bare), "0" * 64)

    judged = sum(item.isolation is not None for run in record.part(MAIN) for item in run.attempts)
    assert f"**In {judged:,} attempts no wall stood there (`none`).**" in paragraphs(text)[4]
    assert "**THE KNOWN TRUTH DID NOT COME OUT.** `worse` is undecided" in text
    assert "no wall stood there" not in REPORT.read_text(encoding="utf-8")


def test_every_verdict_has_its_reasons_and_its_remarks(record: Record) -> None:
    text = REPORT.read_text(encoding="utf-8")
    for item in record.result.comparisons:
        start = text.index(f"### `{item.candidate}` against `baseline`: {item.verdict}\n")
        part = text[start : text.index("\n##", start + 1)]
        assert item.reasons and item.remarks
        for said in (*item.reasons, *item.remarks):
            assert f"- `{said.code}`: {said.text}.\n" in part + "\n"
        assert "- `limit-judged-afterwards`: the token limit was not enforced." in part


def test_a_limit_is_called_enforced_only_where_the_runner_stops_the_arm() -> None:
    text = REPORT.read_text(encoding="utf-8")
    lines = [line for line in text.splitlines() if "enforced" in line]
    assert sum(line.startswith("- **Time: enforced.**") for line in lines) == 1
    others = [line for line in lines if not line.startswith("- **Time: enforced.**")]
    assert others
    assert all("not enforced" in line for line in others)


def test_the_report_names_what_it_is_made_of(record: Record) -> None:
    text = REPORT.read_text(encoding="utf-8")
    assert f"`{record.plan.digest()}`" in text
    assert f"`{record_digest(STORED)}`" in text
    for run in record.runs:
        assert f"{run.part} run on {run.suite} `{run.journal_sha256}`" in text
    for suite in record.suites.values():
        assert f"`{suite.sha256}`" in text
    # Every run that the statistics used is one of these.
    used = {(run.run_sha256, run.attempts) for run in record.result.runs}
    assert used == {(run.journal_sha256, len(run.attempts)) for run in record.part(MAIN)}


def test_another_run_changes_only_the_marked_line(record: Record) -> None:
    """Everything that a second run has of its own: times, a random token in the journal and what
    follows from its digest. The scripts do the same again, and so does the grader."""

    def slower(item: RecordedAttempt) -> RecordedAttempt:
        assert item.wall_ms is not None
        return replace(item, wall_ms=item.wall_ms + 111)

    runs = tuple(
        replace(
            run,
            journal_sha256=f"{number:064x}",
            started_utc="2027-01-01T00:00:00Z",
            finished_utc="2027-01-01T00:10:00Z",
            attempts=tuple(map(slower, run.attempts)),
        )
        for number, run in enumerate(record.runs, 1)
    )
    again = replace(record, runs=runs, python_version="3.12.99", computer=computer(record))
    digest = again.plan.digest()
    assert digest != record.plan.digest()
    main = tuple(replace(run, plan_sha256=digest) for run in again.part(MAIN))
    again = replace(again, runs=(*again.part(EARLIER), *main))
    again.check()

    first = render(record, record_digest(STORED)).splitlines()
    second = render(again, "f" * 64).splitlines()

    different = [n for n, lines in enumerate(zip(first, second, strict=True)) if len({*lines}) > 1]
    assert len(different) == 1
    assert first[different[0]].startswith(MARK)
    assert sum(MARK in line for line in first) == 1


def computer(record: Record) -> dict[str, object]:
    return {**record.computer, "processors": 4, "memory_bytes": 8 * 2**30}


def test_an_unknown_price_is_unknown_and_never_zero(record: Record) -> None:
    def free(item: RecordedAttempt) -> RecordedAttempt:
        return replace(item, cost_usd=None) if item.arm == "cheaper" else item

    text = render(changed(record, free), "0" * 64)

    assert "| `cheaper` | unknown | unknown | unknown | unknown |" in text
    assert "`price-known-for-one-arm`" in text
    assert re.search(
        r"^\| Cost per solved task, ratio \| unknown \| unknown \| unknown \|$", text, re.M
    )


@pytest.mark.parametrize(
    ("arm", "acts_like", "verdict"),
    [("equal", "worse", "worse"), ("cheaper", "worse", "worse"), ("worse", "equal", "undecided")],
)
def test_a_verdict_against_the_known_truth_is_said_loudly(
    record: Record, arm: str, acts_like: str, verdict: str
) -> None:
    """The attempts of one script under the name of another. No tool is changed for this."""
    acted = {
        (item.task, item.repetition): item
        for run in record.part(MAIN)
        for item in run.attempts
        if item.arm == acts_like
    }

    def swapped(item: RecordedAttempt) -> RecordedAttempt:
        if item.arm != arm:
            return item
        return replace(acted[item.task, item.repetition], arm=arm, attempt=item.attempt)

    other = changed(record, swapped)

    [wrong] = wrong_verdicts(other.result)
    assert wrong.startswith(f"`{arm}` is {verdict}, and by its script it is ")
    text = render(other, "0" * 64)
    assert f"**THE KNOWN TRUTH DID NOT COME OUT.** {wrong}. No verdict below may be used." in text
    assert "The tools hold" not in text
    assert wrong_verdicts(record.result) == []


def test_a_warning_of_the_runner_reaches_the_reader(record: Record) -> None:
    first = replace(record.runs[2], warnings=("ERR_NOT_STARTED: 2 times",))
    text = render(replace(record, runs=(*record.runs[:2], first, record.runs[3])), "0" * 64)
    assert "Warnings of the runner: the main run on evals/dev: ERR_NOT_STARTED: 2 times." in text
