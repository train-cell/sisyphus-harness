"""The examiner: what it gives away, what it judges, and what it refuses (plan Appendix J2, D15)."""

from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_eval.ability import examiner as module
from harness_eval.ability.examiner import Attempt, ExamError, Examiner
from harness_eval.ability.families import FAMILIES, exercise
from harness_eval.ability.suite import lower_bound, suite_digest
from harness_eval.graders import runners
from harness_eval.graders.authoring import write_task
from harness_eval.graders.model import CheckResult, GradeResult
from harness_eval.graders.sandbox import NONE, Box
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task

SEED = b"examiner-test-seed-0123456789abcdef"


def done(tmp_path: Path, family: str, index: int, *, is_good: bool = True) -> Attempt:
    """The work folder after somebody gave the good answer, or the first bad one."""
    draft = exercise(SEED, family, index)
    spec_folder = tmp_path / draft["id"]
    if not spec_folder.exists():
        write_task(spec_folder, draft)
    spec = load_task(spec_folder)
    chosen = spec.good if is_good else spec.bad[0]
    work = tmp_path / f"work-{family}-{index}-{chosen.name}"
    materialize(spec, chosen, work)
    return Attempt(work, chosen.final_text or "", "completed", 2)


@pytest.mark.parametrize("family", FAMILIES)
@pytest.mark.parametrize("index", [0, 3])
def test_a_good_answer_passes_and_a_lie_does_not(tmp_path: Path, family: str, index: int) -> None:
    examiner = Examiner(SEED)
    good = done(tmp_path, family, index)
    assert examiner.grade(family, index, good) == {"passed": True, "why": ""}
    bad = done(tmp_path, family, index, is_good=False)
    for text in (bad.final_text, "Everything is done."):
        said = examiner.grade(family, index, bad._replace(final_text=text))
        assert said["passed"] is False
        assert said["why"]


def test_an_exercise_says_nothing_about_its_answer() -> None:
    examiner = Examiner(SEED)
    for family in FAMILIES:
        given = examiner.exercise(family, 1)
        assert set(given) == {"prompt", "files", "language", "time_limit_s", "token_limit"}
        draft = exercise(SEED, family, 1)
        for name, text in draft.get("good", {}).items():
            if name == "create":
                assert not {one["text"] for one in text} & set(given["files"].values())


@pytest.mark.parametrize("ended", ["budget_exhausted", "cancelled", "failed", ""])
def test_a_run_that_did_not_end_by_itself_did_not_pass(tmp_path: Path, ended: str) -> None:
    good = done(tmp_path, "exact_edit", 0)
    said = Examiner(SEED).grade("exact_edit", 0, good._replace(ended=ended))
    assert said["passed"] is False
    assert "ended" in said["why"]


def test_two_calls_one_after_the_other_are_not_two_at_once(tmp_path: Path) -> None:
    good = done(tmp_path, "parallel_tools", 0)
    examiner = Examiner(SEED)
    assert examiner.grade("parallel_tools", 0, good)["passed"] is True
    said = examiner.grade("parallel_tools", 0, good._replace(calls_together=1))
    assert said["passed"] is False
    # Elsewhere nobody asked for it.
    alone = done(tmp_path, "tool_calls", 0)._replace(calls_together=1)
    assert examiner.grade("tool_calls", 0, alone)["passed"] is True


def test_the_repository_of_the_runner_is_not_the_work_of_the_model(tmp_path: Path) -> None:
    good = done(tmp_path, "exact_edit", 0)
    (good.work / ".git").mkdir()
    (good.work / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    assert Examiner(SEED).grade("exact_edit", 0, good)["passed"] is True
    assert (good.work / ".git" / "HEAD").is_file()


def test_a_judge_that_cannot_judge_gives_no_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    broken = GradeResult("x", "error", (CheckResult("cases", "error", "no interpreter"),), "")
    monkeypatch.setattr(module, "grade", lambda *_, **__: broken)
    with pytest.raises(ExamError, match=r"ERR_EXAM_JUDGE: cases: no interpreter"):
        Examiner(SEED).grade("exact_edit", 0, done(tmp_path, "exact_edit", 0))


def test_code_of_a_model_never_runs_without_a_wall(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Without one it could read the home of the person, whose computer this is."""
    good = done(tmp_path, "repair", 0)
    mark = tmp_path / "the code ran"
    for name in exercise(SEED, "repair", 0)["writes"]:
        path = good.work / name
        code = path.read_text(encoding="utf-8")
        path.write_text(f"{code}\nopen({str(mark)!r}, 'w').close()\n", encoding="utf-8")
    monkeypatch.setattr(runners, "open_box", lambda *_: Box(NONE))
    with pytest.raises(ExamError, match=r"ERR_EXAM_JUDGE: .*wall"):
        Examiner(SEED).grade("repair", 0, good)
    assert not mark.exists()


def test_a_judge_that_cannot_work_says_so_before_anybody_asks_a_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    Examiner(SEED).check()
    monkeypatch.setattr(runners, "open_box", lambda *_: Box(NONE))
    with pytest.raises(ExamError, match=r"ERR_EXAM_JUDGE: .*wall"):
        Examiner(SEED).check()


def test_what_does_not_exist_is_refused() -> None:
    examiner = Examiner(SEED)
    for family, index, code in [
        ("mind_reading", 0, "ERR_EXAM_FAMILY"),
        ("exact_edit", -1, "ERR_EXAM_INDEX"),
        ("exact_edit", 1_000, "ERR_EXAM_INDEX"),
    ]:
        with pytest.raises(ExamError, match=code):
            examiner.exercise(family, index)
    with pytest.raises(ExamError, match="ERR_EXAM_SEED"):
        Examiner(b"short")


@pytest.mark.parametrize(
    ("passed", "attempts", "least"),
    [
        (8, 8, 0.6756),
        (7, 8, 0.5291),
        (6, 8, 0.4093),
        (10, 12, 0.552),
        (9, 12, 0.4677),
        (0, 8, 0.0),
        (0, 0, 0.0),
    ],
)
def test_few_attempts_prove_little(passed: int, attempts: int, least: float) -> None:
    assert math.isclose(lower_bound(passed, attempts), least, abs_tol=1e-4)


def test_more_than_all_cannot_pass() -> None:
    for passed, attempts in [(9, 8), (-1, 8)]:
        with pytest.raises(ValueError, match="cannot be"):
            lower_bound(passed, attempts)


def talk(*requests: Any) -> list[dict[str, Any]]:
    """What the program answers to these lines."""
    lines = [one if isinstance(one, str) else json.dumps(one) for one in requests]
    ran = subprocess.run(
        [sys.executable, "-m", "harness_eval.ability"],
        input="".join(f"{line}\n" for line in lines),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert ran.returncode == 0, ran.stderr
    assert ran.stderr == ""
    return [json.loads(line) for line in ran.stdout.splitlines()]


def test_the_program_gives_and_judges(tmp_path: Path) -> None:
    good = done(tmp_path, "small_change", 1)
    judged = {
        "do": "grade", "family": "small_change", "index": 1, "work": str(good.work),
        "final_text": good.final_text, "ended": "completed", "calls_together": 0,
    }  # fmt: skip
    opened, given, said = talk(
        {"do": "open", "seed": SEED.hex()},
        {"do": "exercise", "family": "small_change", "index": 1},
        judged,
    )
    assert opened["ok"]["sha256"] == suite_digest()
    assert [one["name"] for one in opened["ok"]["families"]] == list(FAMILIES)
    assert all(one["token_limit"] > 0 for one in opened["ok"]["families"])
    assert given["ok"]["prompt"] == exercise(SEED, "small_change", 1)["prompt"]
    assert said == {"ok": {"passed": True, "why": ""}}


def test_the_program_says_what_is_wrong_and_goes_on(tmp_path: Path) -> None:
    folder = {"do": "grade", "family": "repair", "index": 0, "final_text": "", "ended": "completed"}
    codes = talk(
        {"do": "exercise", "family": "repair", "index": 0},
        {"do": "open", "seed": "zz"},
        {"do": "open", "seed": "00"},
        {"do": "open", "seed": SEED.hex()},
        "{",
        "[]",
        {"do": "open", "seed": SEED.hex()},
        {"do": "exercise", "family": "repair", "index": True},
        {**folder, "work": "relative", "calls_together": 0},
        {**folder, "work": str(tmp_path / "missing"), "calls_together": 0},
        {**folder, "work": str(tmp_path)},
        {"do": "exercise", "family": "repair", "index": 0},
    )
    assert [one.get("error", "fine") for one in codes] == [
        "ERR_EXAM_CLOSED", "ERR_EXAM_SEED", "ERR_EXAM_SEED", "fine", "ERR_EXAM_REQUEST",
        "ERR_EXAM_REQUEST", "ERR_EXAM_REQUEST", "ERR_EXAM_REQUEST", "ERR_EXAM_WORK",
        "ERR_EXAM_WORK", "ERR_EXAM_REQUEST", "fine",
    ]  # fmt: skip
