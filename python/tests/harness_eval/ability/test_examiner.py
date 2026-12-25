"""The examiner: what it gives away, what it judges, and what it refuses (plan Appendix J2, D15)."""

from __future__ import annotations

import json
import math
import os
import subprocess
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest
from harness_eval.ability.examiner import Attempt, ExamError, Examiner
from harness_eval.ability.families import FAMILIES, exercise
from harness_eval.ability.suite import VERSION, lower_bound, suite_digest
from harness_eval.graders.authoring import write_task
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


SEEDED = {"seed": SEED.hex()}
# A computer on which no wall stands: here the system refuses to start its program for walls. On
# Linux the path below names no `bwrap`.
FORBIDDEN = '(version 1)(allow default)(deny process-exec* (literal "/usr/bin/sandbox-exec"))'
WITHOUT_A_WALL = ("/usr/bin/sandbox-exec", "-p", FORBIDDEN) if sys.platform == "darwin" else ()


def say(
    question: Any, *, start: Sequence[str] = (), env: Mapping[str, str] | None = None
) -> dict[str, Any]:
    """What the program answers to this question, in a computer like the kernel starts it in."""
    ran = subprocess.run(
        [*start, sys.executable, "-I", "-B", "-m", "harness_eval.ability"],
        input=question if isinstance(question, str) else json.dumps(question),
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert ran.returncode == 0, ran.stderr
    assert ran.stderr == ""
    said: dict[str, Any] = json.loads(ran.stdout)
    assert said.pop("suite") == {"version": VERSION, "sha256": suite_digest()}
    return said


def grading(family: str, index: int, work: Attempt) -> dict[str, Any]:
    return {**SEEDED, "do": "grade", "family": family, "index": index, **work._asdict()} | {
        "work": str(work.work)
    }


def test_the_program_gives_and_judges(tmp_path: Path) -> None:
    families = say({**SEEDED, "do": "suite"})["ok"]["families"]
    assert [one["name"] for one in families] == list(FAMILIES)
    assert all(one["token_limit"] > 0 and one["time_limit_s"] > 0 for one in families)
    assert say({**SEEDED, "do": "check"})["ok"]["families"] == families
    given = say({**SEEDED, "do": "exercise", "family": "small_change", "index": 1})
    assert given["ok"]["prompt"] == exercise(SEED, "small_change", 1)["prompt"]
    good = done(tmp_path, "small_change", 1)
    assert say(grading("small_change", 1, good)) == {"ok": {"passed": True, "why": ""}}
    lie = done(tmp_path, "small_change", 1, is_good=False)
    assert say(grading("small_change", 1, lie))["ok"]["passed"] is False


def test_code_of_a_model_never_runs_without_a_wall(tmp_path: Path) -> None:
    """Without one it could read the home of the person, whose computer this is."""
    good = done(tmp_path, "repair", 0)
    mark = tmp_path / "the code ran"
    for name in exercise(SEED, "repair", 0)["writes"]:
        path = good.work / name
        code = path.read_text(encoding="utf-8")
        path.write_text(f"{code}\nopen({str(mark)!r}, 'w').close()\n", encoding="utf-8")
    path_only = {"PATH": "/nowhere"}
    for question in (grading("repair", 0, good), {**SEEDED, "do": "check"}):
        # The second one is asked before anybody asks a model, which can cost money.
        said = say(question, start=WITHOUT_A_WALL, env=path_only)
        assert said["error"] == "ERR_EXAM_JUDGE"
        assert "wall" in said["detail"]
    assert not mark.exists()


def test_a_judge_without_its_programs_gives_no_result() -> None:
    """Some exercises are in TypeScript, and this computer has no Node on its path."""
    without_node = {"PATH": "/usr/bin:/bin"}
    assert not any(os.access(f"{folder}/node", os.X_OK) for folder in ("/usr/bin", "/bin"))
    said = say({**SEEDED, "do": "check"}, env=without_node)
    assert said == {"error": "ERR_EXAM_JUDGE", "detail": said["detail"]}
    assert "node" in said["detail"]


def test_the_program_says_what_is_wrong(tmp_path: Path) -> None:
    given = {**SEEDED, "do": "exercise", "family": "repair", "index": 0}
    work = {**given, "do": "grade", "final_text": "", "ended": "completed", "calls_together": 0}
    for question, code in [
        ("", "ERR_EXAM_REQUEST"),
        ("{", "ERR_EXAM_REQUEST"),
        ("[]", "ERR_EXAM_REQUEST"),
        ("{}", "ERR_EXAM_REQUEST"),
        ({**SEEDED, "do": "open"}, "ERR_EXAM_REQUEST"),
        ({**SEEDED, "do": ["suite"]}, "ERR_EXAM_REQUEST"),
        ({"do": "suite"}, "ERR_EXAM_REQUEST"),
        ({"do": "suite", "seed": "zz"}, "ERR_EXAM_SEED"),
        ({"do": "suite", "seed": "00"}, "ERR_EXAM_SEED"),
        ({**given, "index": True}, "ERR_EXAM_REQUEST"),
        ({**given, "index": 1_000}, "ERR_EXAM_INDEX"),
        ({**given, "family": "mind_reading"}, "ERR_EXAM_FAMILY"),
        ({**work, "work": "relative"}, "ERR_EXAM_WORK"),
        ({**work, "work": str(tmp_path / "missing")}, "ERR_EXAM_WORK"),
        ({**work, "work": str(tmp_path), "calls_together": "2"}, "ERR_EXAM_REQUEST"),
    ]:
        said = say(question)
        assert said["error"] == code, question
        assert said["detail"]
