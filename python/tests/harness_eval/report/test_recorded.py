"""The stored attempts: what is read back, and what is refused (plan §11.3, §11.4)."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import shutil
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.report.errors import ReportError
from harness_eval.report.experiment import ARMS
from harness_eval.report.recorded import MAIN, load, save
from tests.harness_eval.report.report_kit import REPO, STORED


@pytest.fixture
def stored(tmp_path: Path) -> Path:
    return Path(shutil.copytree(STORED, tmp_path / "recorded"))


def rewrite(folder: Path, change: Callable[[dict[str, Any]], object]) -> None:
    path = folder / "record.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    change(data)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def with_table(folder: Path, name: str, change: Callable[[str], str]) -> None:
    """Change a table and put its new digest into the record, as somebody would who hides it."""
    path = folder / name
    text = change(path.read_text(encoding="utf-8"))
    path.write_text(text, encoding="utf-8")
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()

    def renew(data: dict[str, Any]) -> None:
        for run in data["runs"]:
            if f"{run['part']}-{run['suite']}.jsonl" == name:
                run["table_sha256"] = digest

    rewrite(folder, renew)


def test_the_stored_record_is_whole() -> None:
    record = load(STORED)
    for run in record.runs:
        tasks = {task.task for task in record.suites[run.suite].tasks}
        arms = ARMS if run.part == MAIN else ARMS[:1]
        cells = {(item.arm, item.task, item.repetition) for item in run.attempts}
        turns = range(run.repetitions)
        assert cells == {(arm, task, turn) for arm in arms for task in tasks for turn in turns}
        assert [item.attempt for item in run.attempts] == list(range(1, len(run.attempts) + 1))


def test_every_stored_attempt_is_what_the_script_does_today() -> None:
    """All of them, without the arena: what the script would print and whether it would solve the
    task. A changed script makes the stored attempts old, and this says so."""
    folder = REPO / "evals" / "dev" / "arms"
    spec = importlib.util.spec_from_file_location("scripted", folder / "scripted.py")
    assert spec is not None and spec.loader is not None
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    profiles = json.loads((folder / "profiles.json").read_text(encoding="utf-8"))
    record = load(STORED)
    assert record.profiles == profiles
    for run in record.runs:
        family = {task.task: task.family for task in record.suites[run.suite].tasks}
        for item in run.attempts:
            profile = profiles[item.arm]
            solved = script.is_solved(item.arm, profile, item.task, family[item.task])
            assert item.outcome == ("solved" if solved else "failed"), item
            calls = script.usage(item.arm, profile["work"], item.task)
            cached = sum(call["input_tokens_details"]["cached_tokens"] for call in calls)
            assert item.input_cached_tokens == cached
            assert item.input_uncached_tokens == sum(c["input_tokens"] for c in calls) - cached
            assert item.output_tokens == sum(call["output_tokens"] for call in calls)


def test_unknown_values_and_long_fractions_survive(tmp_path: Path) -> None:
    record = load(STORED)
    first, *rest = record.runs[2].attempts
    odd = replace(
        first,
        outcome="crashed",
        incident=True,
        over_budget=None,
        input_uncached_tokens=None,
        input_cached_tokens=0,
        cost_usd=0.1 + 0.2,
        wall_ms=None,
        isolation=None,
    )
    run = replace(record.runs[2], attempts=(odd, *rest), warnings=("με τόνους",))
    changed = replace(record, runs=(*record.runs[:2], run, record.runs[3]))

    save(changed, tmp_path)

    back = load(tmp_path)
    assert back == changed
    assert back.runs[2].attempts[0].tokens is None
    assert back.rows(MAIN)[0].tokens is None


def test_a_changed_table_is_refused(stored: Path) -> None:
    path = stored / "main-dev.jsonl"
    path.write_text(path.read_text("utf-8").replace("failed", "solved", 1), encoding="utf-8")
    with pytest.raises(ReportError, match=r"ERR_REPORT_RECORD: main-dev\.jsonl was changed"):
        load(stored)


def test_a_changed_earlier_run_does_not_fit_its_plan(stored: Path) -> None:
    """Also with a new digest: the typical values follow from the earlier run, the plan from them,
    and the digest of the plan stands in the header of the main run."""
    first = json.loads((stored / "earlier-dev.jsonl").read_text("utf-8").splitlines()[1])

    def more(text: str) -> str:
        head, *rows = map(json.loads, text.splitlines())
        task, tokens = head.index("task"), head.index("input_uncached_tokens")
        changed = [row for row in rows if row[task] == first[task]]
        assert len(changed) == 3
        for row in changed:
            row[tokens] += 1
        return "".join(json.dumps(row) + "\n" for row in (head, *rows))

    with_table(stored, "earlier-dev.jsonl", more)
    with pytest.raises(ReportError, match="ERR_REPORT_PLAN"):
        load(stored)


def limits_of_main(data: dict[str, Any]) -> dict[str, dict[str, int]]:
    limits: dict[str, dict[str, int]] = data["runs"][2]["limits"]
    return limits


@pytest.mark.parametrize(
    ("change", "code"),
    [
        (lambda data: data.update(version=0), "ERR_REPORT_RECORD: the record has the version 0"),
        (lambda data: data["plan"].update(limit=4.0), "ERR_REPORT_PLAN"),
        (lambda data: data.update(repetitions=5), "ERR_REPORT_PLAN"),
        (lambda data: data["runs"][3].update(plan_sha256="0" * 64), "ERR_REPORT_PLAN"),
        (lambda data: data["runs"][3].update(plan_sha256=None), "ERR_REPORT_PLAN"),
        (
            lambda data: next(iter(limits_of_main(data).values())).update(token_limit=10**6),
            "ERR_REPORT_LIMITS",
        ),
        (lambda data: data["runs"][2].update(judge_sha256="0" * 64), "not judged by the same code"),
        (lambda data: data["runs"][2].update(suite_sha256="0" * 64), "a run of another suite"),
        (lambda data: data["runs"].pop(), "each part has one run on each suite"),
        (lambda data: data["runs"].reverse(), "each part has one run on each suite"),
        (lambda data: data["arms"].pop("worse"), "the arms are"),
        (lambda data: data["profiles"].pop("equal"), "the arms are"),
        (lambda data: data["suites"]["dev"]["tasks"].pop(), "ERR_REPORT_RECORD"),
        (lambda data: data["suites"]["dev"]["tasks"][0].update(family="other"), "ERR_REPORT_PLAN"),
        (lambda data: data["runs"][0].pop("seed"), "ERR_REPORT_RECORD"),
        (lambda data: data["runs"][0].update(more=1), "ERR_REPORT_RECORD"),
        (lambda data: data.pop("computer"), "ERR_REPORT_RECORD"),
        (lambda data: data.update(suites=[]), "ERR_REPORT_RECORD"),
    ],
)
def test_a_record_that_does_not_fit_together_is_refused(
    stored: Path, change: Callable[[dict[str, Any]], object], code: str
) -> None:
    rewrite(stored, change)
    with pytest.raises(ReportError) as caught:
        load(stored)
    assert code in str(caught.value)


@pytest.mark.parametrize(
    "change",
    [
        lambda text: text.replace('"arm"', '"harness"', 1),
        lambda text: text.replace(",false,", ",0,", 1),
        lambda text: text.replace("\n[2,", '\n["2",', 1),
        lambda text: text.replace("\n[2,", "\n[true,", 1),
        lambda text: text.replace("\n[2,", "\n[2,2,", 1),
        lambda text: text.replace("\n[2,", "\n2,", 1),
        lambda text: text.replace('"solved"', '"won"', 1),
        lambda text: text.replace('"solved"', "null", 1),
        lambda text: "",
    ],
)
def test_a_table_that_cannot_be_read_is_refused(stored: Path, change: Callable[[str], str]) -> None:
    with_table(stored, "earlier-dev.jsonl", change)
    with pytest.raises(ReportError, match="ERR_REPORT_RECORD"):
        load(stored)


@pytest.mark.parametrize("name", ["record.json", "main-frozen.jsonl"])
def test_a_missing_file_is_refused(stored: Path, name: str) -> None:
    (stored / name).unlink()
    with pytest.raises(ReportError, match="ERR_REPORT_RECORD"):
        load(stored)


def test_a_record_that_does_not_fit_is_not_written(tmp_path: Path) -> None:
    record = load(STORED)
    with pytest.raises(ReportError):
        save(replace(record, runs=record.runs[:3]), tmp_path / "new")
    assert not (tmp_path / "new").exists()


def test_the_stored_files_hold_no_path_of_a_computer() -> None:
    for path in sorted(STORED.iterdir()):
        text = path.read_text(encoding="utf-8")
        for private in ("/Users/", "/home/", "/private/", "/var/", "/tmp/", "tmp_base", 'token"'):
            assert private not in text, (path.name, private)
