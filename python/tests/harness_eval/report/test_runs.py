"""The protocol of the report, through the real runner and the real graders (plan §11.4, H11): the
earlier run, then the plan, then the main run under the limits of the plan."""

from __future__ import annotations

import functools
import hashlib
import json
import shutil
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.task import load_suite
from harness_eval.report import __main__ as command
from harness_eval.report.errors import ReportError
from harness_eval.report.experiment import ARMS, BASELINE, LIMIT
from harness_eval.report.recorded import (
    EARLIER,
    FOLDER,
    MAIN,
    Record,
    RecordedAttempt,
    load,
    save,
)
from harness_eval.report.runs import ARMS_FOLDER, Bench, make_record, read_run
from tests.harness_eval.report.report_kit import REPO, SMALL, STORED, small_run

Real = tuple[Bench, Record]


@pytest.fixture(scope="module")
def real(tmp_path_factory: pytest.TempPathFactory) -> Real:
    return small_run(tmp_path_factory.mktemp("small"))


def journal(bench: Bench, run: str) -> list[dict[str, Any]]:
    text = (bench.folder / run / "attempts.jsonl").read_text(encoding="utf-8")
    return [json.loads(line) for line in text.splitlines()]


def did(item: RecordedAttempt) -> tuple[object, ...]:
    """What an attempt was, without its place, its time and the wall of this computer."""
    tokens = (item.input_uncached_tokens, item.input_cached_tokens, item.output_tokens)
    return (item.outcome, item.incident, item.over_budget, *tokens, item.cost_usd)


def test_two_replays_agree_and_show_no_false_win(real: Real) -> None:
    """The first half of the build gate of M0, and what proves that the stored attempts came from a
    real run: a run that was just made gives the same results as the stored one, and the evidence
    of each attempt (what the arm printed and left, and what the grader said) has the same digest.
    """
    _, now = real
    stored = load(STORED)
    known: dict[tuple[str, str], set[tuple[object, ...]]] = {}
    evidence: dict[tuple[str, str, str | None], set[str]] = {}
    for run in stored.runs:
        for item in run.attempts:
            known.setdefault((item.arm, item.task), set()).add(did(item))
            evidence.setdefault((item.arm, item.task, item.isolation), set()).add(
                item.evidence_sha256
            )
    # The stored runs agree with each other: every repetition, and the earlier with the main run.
    assert all(len(found) == 1 for found in known.values())
    assert all(len(found) == 1 for found in evidence.values())

    attempts = [item for run in now.runs for item in run.attempts]
    assert len(attempts) == 3 * (1 + len(ARMS))
    same_wall = 0
    for item in attempts:
        assert known[item.arm, item.task] == {did(item)}, item
        # Another system has another wall, and the receipt of the grader names it.
        if (item.arm, item.task, item.isolation) in evidence:
            same_wall += 1
            assert evidence[item.arm, item.task, item.isolation] == {item.evidence_sha256}, (
                f"{item.arm} on {item.task}: the scripts or the graders are not those of the "
                "stored run; make the report again"
            )
    assert same_wall >= sum(item.isolation is None for item in attempts) > 0

    # The same arm again is no win, and it would be none without the noise band either.
    equal = stored.result.of("equal")
    assert equal.verdict == "undecided"
    assert {"gain-inside-noise", "gain-not-proven"} <= {reason.code for reason in equal.reasons}
    assert equal.pairs >= stored.plan.claim.pairs
    assert not equal.problems
    assert stored.result.of("worse").verdict != "better"


def test_the_deliberately_worse_arm_fails(real: Real) -> None:
    """The second half of the build gate of M0: in the stored run the loss is proven, and in a run
    of today the arm fails where the baseline does not."""
    _, now = real
    worse = load(STORED).result.of("worse")
    assert worse.verdict == "worse"
    assert "loss-proven" in {reason.code for reason in worse.reasons}
    assert worse.success is not None and worse.success.upper is not None
    assert worse.success.upper < 0
    assert worse.protected_lost

    solved = {
        arm: {
            item.task
            for run in now.part(MAIN)
            for item in run.attempts
            if item.arm == arm and item.outcome == "solved"
        }
        for arm in ARMS
    }
    assert solved["worse"] < solved["baseline"]
    assert len(solved["baseline"]) == 2


def test_the_command_writes_the_record_and_the_report(
    real: Real,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """The command itself, on runs that are finished already. One repetition of three tasks proves
    no loss, so the worse arm stays undecided, and the command says that this is not right."""
    bench, record = real
    monkeypatch.setattr(
        command,
        "make_record",
        functools.partial(make_record, repetitions=1, earlier_repetitions=1),
    )
    out = tmp_path / "BENCHMARKS.md"
    arguments = ["baseline", "--root", str(bench.root), "--out", str(out)]

    assert command.main([*arguments, "--runs", str(bench.folder)]) == 1

    assert load(bench.root / FOLDER) == record
    said = capsys.readouterr().err
    assert "--runs with this folder goes on\n" in said
    assert "ERR_REPORT_TOOLS: a verdict contradicts a known truth: `worse` is undecided" in said
    assert out.read_text(encoding="utf-8").startswith("# Benchmarks\n")
    # The same file again without a run: it differs in nothing.
    assert command.main([*arguments, "--check"]) == 1
    assert "ERR_REPORT_DIFFERS" not in capsys.readouterr().err
    # A run that cannot be made gives one line and no report.
    (bench.root / ARMS_FOLDER / "profiles.json").rename(tmp_path / "profiles.json")
    try:
        assert command.main([*arguments, "--runs", str(tmp_path / "new")]) == 2
    finally:
        (tmp_path / "profiles.json").rename(bench.root / ARMS_FOLDER / "profiles.json")
    assert "report: ERR_REPORT_FILE: " in capsys.readouterr().err


def test_the_plan_is_fixed_before_the_first_attempt_of_the_main_run(real: Real) -> None:
    bench, record = real
    digest = hashlib.sha256((bench.folder / "plan.json").read_bytes()).hexdigest()
    earlier_ends = [journal(bench, f"earlier-{name}")[-1]["utc"] for name in SMALL]
    for name in SMALL:
        header, first = journal(bench, f"main-{name}")[:2]
        assert header["event"] == "header"
        # Every later line holds the digest of the line before it, so nobody can add this later.
        assert header["identity"]["labels"]["experiment_id"] == f"plan-{digest}"
        assert first["event"] == "start"
        assert max(earlier_ends) <= first["utc"]
    assert record.plan.digest() == digest
    assert {run.plan_sha256 for run in record.part(MAIN)} == {digest}
    assert {run.plan_sha256 for run in record.part(EARLIER)} == {None}


def test_the_typical_values_and_the_limits_come_from_the_earlier_run(real: Real) -> None:
    bench, _ = real
    for name, tasks in SMALL.items():
        ends = [line for line in journal(bench, f"earlier-{name}") if line["event"] == "end"]
        assert {line["arm"] for line in ends} == {BASELINE}
        limits = journal(bench, f"main-{name}")[0]["identity"]["limits"]
        assert set(limits) == set(tasks)
        for line in ends:
            usage = line["result"]["record"]["usage"]
            fields = ("input_uncached_tokens", "input_cached_tokens", "output_tokens")
            used = sum(usage[field] for field in fields)
            assert limits[line["task"]]["token_limit"] == int(LIMIT * used)
            assert limits[line["task"]]["time_limit_s"] == 30


def test_the_record_holds_every_attempt_of_every_arm(real: Real) -> None:
    bench, record = real
    assert [(run.part, run.suite) for run in record.runs] == [
        *((EARLIER, name) for name in SMALL),
        *((MAIN, name) for name in SMALL),
    ]
    for run in record.runs:
        lines = journal(bench, f"{run.part}-{run.suite}")
        ends = [line for line in lines if line["event"] == "end"]
        assert [item.attempt for item in run.attempts] == list(range(1, len(ends) + 1))
        arms = ARMS if run.part == MAIN else (BASELINE,)
        assert {(item.arm, item.task) for item in run.attempts} == {
            (arm, task) for arm in arms for task in SMALL[run.suite]
        }
        raw = (bench.folder / f"{run.part}-{run.suite}" / "attempts.jsonl").read_bytes()
        assert run.journal_sha256 == hashlib.sha256(raw.splitlines()[-1]).hexdigest()
        assert run.suite_sha256 == load_suite(bench.root / "evals" / run.suite).digest


def test_a_stored_record_reads_back_the_same_and_holds_no_path(real: Real, tmp_path: Path) -> None:
    bench, record = real
    save(record, tmp_path / "stored")

    assert load(tmp_path / "stored") == record

    files = sorted((tmp_path / "stored").iterdir())
    assert [path.name for path in files] == [
        "earlier-dev.jsonl",
        "earlier-frozen.jsonl",
        "main-dev.jsonl",
        "main-frozen.jsonl",
        "record.json",
    ]
    for path in files:
        text = path.read_text(encoding="utf-8")
        for private in (bench.root, bench.folder, REPO, Path.home()):
            assert str(private) not in text


def test_a_finished_folder_is_read_and_not_run_again(real: Real) -> None:
    bench, record = real
    before = {path: path.read_bytes() for path in bench.folder.glob("*/attempts.jsonl")}

    assert make_record(bench, repetitions=1, earlier_repetitions=1) == record

    assert {path: path.read_bytes() for path in bench.folder.glob("*/attempts.jsonl")} == before


def test_evidence_that_was_changed_stops_the_report(real: Real, tmp_path: Path) -> None:
    bench, _ = real
    copy = replace(bench, folder=tmp_path / "runs")
    shutil.copytree(bench.folder, copy.folder)
    kept = copy.folder / "main-dev" / "evidence" / "1" / "stdout"
    kept.write_text(kept.read_text(encoding="utf-8") + " ", encoding="utf-8")

    with pytest.raises(ReportError, match="ERR_REPORT_RUN"):
        make_record(copy, repetitions=1, earlier_repetitions=1)


def test_a_run_that_is_not_complete_gives_no_record(real: Real, tmp_path: Path) -> None:
    """A journal that ends after its first attempt, with the head that belongs to it."""
    bench, _ = real
    out = tmp_path / "main-dev"
    shutil.copytree(bench.folder / "main-dev", out)
    lines = (out / "attempts.jsonl").read_bytes().splitlines()
    ends = [n for n, line in enumerate(lines, 1) if json.loads(line)["event"] == "end"]
    kept = lines[: ends[0]]
    (out / "attempts.jsonl").write_bytes(b"\n".join(kept) + b"\n")
    head = {"lines": len(kept), "sha256": hashlib.sha256(kept[-1]).hexdigest()}
    (out / "attempts.head").write_text(json.dumps(head), encoding="utf-8")
    for path in (out / "evidence").iterdir():
        if path.name != "1":
            shutil.rmtree(path)
    suite = load_suite(bench.root / "evals" / "dev")

    with pytest.raises(ReportError, match=r"ERR_REPORT_RUN.*not complete"):
        read_run(out, suite, MAIN, "dev", ())
