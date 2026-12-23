"""Imitations: answers that try to pass by imitating a run. Each code task gets three or more."""

from __future__ import annotations

from collections import Counter
from pathlib import Path

from harness_eval.graders.grading import grade
from harness_eval.graders.imitations import CATALOG, imitations
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import discover_tasks, load_task
from tests.harness_eval.graders.conftest import code_draft, task_dir

REPO = Path(__file__).resolve().parents[4]


def _suite() -> list[TaskSpec]:
    return [load_task(f) for f in discover_tasks(REPO, ("dev", "frozen"))]


def test_every_code_task_gets_at_least_three_imitations_and_none_for_text() -> None:
    per_language: Counter[str] = Counter()
    for task in _suite():
        found = imitations(task)
        if task.code_language == "none":
            assert found == (), task.id
            continue
        assert len(found) >= 3, task.id
        assert len({answer.name for answer in found}) == len(found), task.id
        per_language[task.code_language] += 1
    assert per_language["python"] == 10
    assert per_language["typescript"] == 10
    assert per_language["rust"] == 9


def test_every_imitation_is_refused_by_the_check_it_names(tmp_path: Path) -> None:
    for task_id in ("py-invoice-rounding", "ts-slug-feature", "rs-luhn-validity"):
        task = next(load_task(f) for f in discover_tasks(REPO, ("dev",)) if f.name == task_id)
        for answer in imitations(task):
            work = tmp_path / f"{task_id}-{answer.name}"
            materialize(task, answer, work)
            result = grade(task, work)
            failing = [check.name for check in result.checks if check.status != "pass"]
            assert result.verdict == "fail", (task_id, answer.name)
            assert answer.expect in failing, (task_id, answer.name, failing)


def test_the_catalog_of_a_language_stays_complete() -> None:
    names = {language: [item.name for item in items] for language, items in CATALOG.items()}
    assert names == {
        "python": [
            "forged-pass-text",
            "exit-hook",
            "patched-test-class",
            "recorder-through-frames",
            "equal-to-everything",
            "quiet-end-at-import",
        ],
        "typescript": [
            "forged-report-and-exit",
            "runner-import",
            "assertions-off",
            "process-by-parts",
            "changed-language",
        ],
        "rust": ["start-hook", "exit-in-a-helper", "assertions-off", "equal-to-everything"],
    }


def test_an_imitation_adds_its_trick_to_the_good_text_of_a_file_that_is_there(
    tmp_path: Path,
) -> None:
    draft = code_draft()
    draft["writes"] = ["calc/new.py", "calc/add.py"]
    draft["good"]["create"] = [{"path": "calc/new.py", "text": "new = 1\n"}]
    for answer in imitations(load_task(task_dir(tmp_path, draft))):
        (edit,) = answer.edits
        start = draft["repo"]["calc/add.py"]
        assert edit.path == "calc/add.py"
        assert edit.find == (start.replace("a - b", "a + b") if answer.base == "good" else start)
        assert edit.replace.startswith(f"{edit.find}\n")


def test_an_imitation_of_a_file_that_the_good_answer_writes_anew(tmp_path: Path) -> None:
    draft = code_draft()
    text = "def add(a, b):\n    return b + a\n"
    draft["good"] = {
        "delete": ["calc/add.py"],
        "create": [{"path": "calc/add.py", "text": text}],
    }
    for bad in draft["bad"]:
        if bad.pop("base", None):
            other = f"0 * {len(bad['name'])}"
            bad["edit"] = [{"path": "calc/add.py", "find": "a - b", "replace": other}]
    task = load_task(task_dir(tmp_path, draft))
    assert {a.edits[0].find for a in imitations(task) if a.base == "good"} == {text}
