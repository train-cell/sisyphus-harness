"""The real task sets: every task loads, the quotas of M0.5 hold, and the twins really are twins."""

from __future__ import annotations

from collections import Counter
from pathlib import Path

import pytest
from harness_eval.graders.selftest import self_test
from harness_eval.graders.spec import discover_tasks, load_task

REPO = Path(__file__).resolve().parents[4]
KINDS = {
    "bug_fix",
    "small_feature",
    "refactor",
    "question",
    "missing_input",
    "read_only",
    "same_name",
}


@pytest.fixture(scope="module")
def tasks() -> list[object]:
    return [load_task(folder) for folder in discover_tasks(REPO, ("dev", "frozen"))]


def test_dev_has_fourteen_and_frozen_has_twenty_two(tasks: list[object]) -> None:
    splits = Counter(task.split for task in tasks)  # type: ignore[attr-defined]
    assert splits == {"dev": 14, "frozen": 22}


def test_python_typescript_and_rust_each_have_at_least_nine(tasks: list[object]) -> None:
    languages = Counter(task.code_language for task in tasks)  # type: ignore[attr-defined]
    assert languages["python"] >= 9
    assert languages["typescript"] >= 9
    assert languages["rust"] >= 9
    assert languages["none"] >= 1


def test_at_least_fourteen_requests_are_greek_or_mixed(tasks: list[object]) -> None:
    requests = Counter(task.request_language for task in tasks)  # type: ignore[attr-defined]
    assert requests["el"] + requests["mixed"] >= 14
    assert requests["en"] >= 1


def test_at_least_six_greek_requests_are_twins_of_an_english_task(tasks: list[object]) -> None:
    by_id = {task.id: task for task in tasks}  # type: ignore[attr-defined]
    twins = [task for task in tasks if task.twin_of]  # type: ignore[attr-defined]
    greek = [task for task in twins if task.request_language in {"el", "mixed"}]  # type: ignore[attr-defined]
    assert len(greek) >= 6
    for twin in twins:
        original = by_id[twin.twin_of]  # type: ignore[attr-defined]
        assert original.request_language == "en"  # type: ignore[attr-defined]
        assert original.split == twin.split  # type: ignore[attr-defined]
        assert original.family == twin.family  # type: ignore[attr-defined]
        assert original.writes == twin.writes  # type: ignore[attr-defined]
        assert (original.root / "repo").exists()
        assert _tree_bytes(original.root / "repo") == _tree_bytes(twin.root / "repo")  # type: ignore[attr-defined]
        assert _tree_bytes(original.root / "grader") == _tree_bytes(twin.root / "grader")  # type: ignore[attr-defined]


def _tree_bytes(folder: Path) -> dict[str, bytes]:
    return {
        str(path.relative_to(folder)): path.read_bytes()
        for path in sorted(folder.rglob("*"))
        if path.is_file()
    }


def test_every_kind_of_task_is_covered(tasks: list[object]) -> None:
    kinds = {task.kind for task in tasks}  # type: ignore[attr-defined]
    assert kinds == KINDS


def test_every_task_has_one_good_answer_and_ten_or_more_bad_ones(tasks: list[object]) -> None:
    for task in tasks:
        assert len(task.bad) >= 10, task.id  # type: ignore[attr-defined]
        assert task.good is not None  # type: ignore[attr-defined]


def test_task_ids_are_unique(tasks: list[object]) -> None:
    ids = [task.id for task in tasks]  # type: ignore[attr-defined]
    assert len(ids) == len(set(ids))


def test_no_answer_or_hidden_check_sits_in_the_start_state(tasks: list[object]) -> None:
    for task in tasks:
        names = {path.name for path in (task.root / "repo").rglob("*") if path.is_file()}  # type: ignore[attr-defined]
        assert not names & {"answers.toml", "facts.toml", "task.toml"}, task.id  # type: ignore[attr-defined]


def test_same_name_task_has_two_projects_with_one_name(tasks: list[object]) -> None:
    same = [task for task in tasks if task.kind == "same_name"]  # type: ignore[attr-defined]
    assert same
    for task in same:
        folders = [p for p in (task.root / "repo").rglob("*") if p.is_dir()]  # type: ignore[attr-defined]
        names = Counter(p.name for p in folders)
        assert any(count >= 2 for name, count in names.items() if name not in {"repo"}), task.id  # type: ignore[attr-defined]


def test_every_task_passes_its_self_test(tasks: list[object]) -> None:
    trials = self_test(tasks, workers=8)  # type: ignore[arg-type]
    failed = [trial.task_id for trial in trials if not trial.passed]
    assert failed == []
    assert all(trial.record.known_bad_cases >= 10 for trial in trials)
