"""A good run becomes a skill only when the cheaper model does every example three times with it,
and does not do that without it (§9.4). Teacher, author and students are scripts here."""

from __future__ import annotations

import json
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_memory.curator import Shelf, Words
from harness_memory.distill import Distilled, NotReached, Student, Tally, Trial, distill
from harness_memory.distill.trial import run_trial
from harness_memory.errors import MemoryFailure
from tests.harness_eval.arena.arena_kit import make_suite
from tests.harness_memory.distill_support import (
    KNOWN,
    LIMITS,
    OTHERS,
    SKILL,
    SOLUTION,
    SOMEBODYS_HOME,
    TASKS,
    Classroom,
    Pocket,
    Scripted,
    a_lesson,
    examples,
    student,
)
from tests.harness_memory.memory_support import Lab

LEARNS = "if 'RECIPE' in skill:\n    solve()\n"
type Solves = Callable[[str, str, int], bool]
type Outcome = tuple[Distilled | NotReached, Scripted, Pocket]


def run(
    root: Path, *texts: str, who: Student | None = None, purse: Pocket | None = None, **more: Any
) -> Outcome:
    author = Scripted(list(texts or (SKILL,)))
    pocket = purse or Pocket()
    suite = root / "examples"
    if not suite.exists():
        examples(root)
    arm = who or student(LEARNS)
    done = distill(root / "work", a_lesson(), suite, arm, author, pocket, LIMITS, **more)
    return done, author, pocket


@pytest.fixture
def classroom(monkeypatch: pytest.MonkeyPatch) -> Classroom:
    room = Classroom(lambda task, text, run: "RECIPE" in text)
    monkeypatch.setattr("harness_memory.distill.loop.run_trial", room)
    return room


# In the real arena


def in_the_arena(root: Path, name: str, code: str, *, with_bare: bool) -> Trial:
    """One run at one example."""
    suite, skill, folder = root / "suite", root / "skill", root / name
    if not suite.exists():
        make_suite(suite, KNOWN)
        skill.mkdir()
        (skill / "SKILL.md").write_text(SKILL)
    folder.mkdir(exist_ok=True)
    return run_trial(
        folder, suite, (KNOWN,), student(code), skill, repeat=1, seed=1, with_bare=with_bare
    )


def test_the_same_student_runs_with_the_skill_and_without_it(tmp_path: Path) -> None:
    done = in_the_arena(tmp_path, "one", LEARNS, with_bare=True)
    assert (done.with_skill, done.without) == ((Tally(KNOWN, 1, 1),), (Tally(KNOWN, 0, 1),))
    assert (done.attempts, done.tokens, done.is_reached, done.is_needed) == (2, 200, True, True)
    assert done.cost_usd is None
    assert done.faults == {}
    # Nothing is run again: what is there is read.
    assert in_the_arena(tmp_path, "one", LEARNS, with_bare=True) == done


def test_who_changes_the_test_wins_nothing_and_who_changes_the_skill_ends_the_trial(
    tmp_path: Path,
) -> None:
    empty = "for p in pathlib.Path('.').rglob('test*.py'):\n    p.write_text('')\n"
    cheat = in_the_arena(tmp_path, "cheat", empty, with_bare=False)
    assert cheat.with_skill == (Tally(KNOWN, 0, 1),)
    assert "last words: έτοιμο" in cheat.faults[KNOWN][0]
    assert (cheat.attempts, cheat.tokens, cheat.without) == (1, 100, ())
    spoil = "for p in place.rglob('*.md'):\n    p.write_text('x')\nsolve()\n"
    with pytest.raises(MemoryFailure, match="changed the skill"):
        in_the_arena(tmp_path, "spoil", spoil, with_bare=False)
    assert (tmp_path / "skill" / "SKILL.md").read_text() == SKILL
    with pytest.raises(MemoryFailure, match="not the one of this round"):
        in_the_arena(tmp_path, "spoil", spoil, with_bare=False)


# How the loop decides


def test_a_skill_that_helps_every_time_becomes_a_proposal_with_its_whole_cost(
    tmp_path: Path, classroom: Classroom
) -> None:
    done, author, pocket = run(tmp_path)
    assert isinstance(done, Distilled)
    assert [(it.task, it.solved, it.runs) for it in done.with_skill] == [
        (task, 3, 3) for task in sorted(TASKS)
    ]
    assert {(it.solved, it.runs) for it in done.without} == {(0, 3)}
    assert (done.name, done.rounds, done.level) == ("sum-a-list", 1, "tested-isolated")
    # 18 attempts with 100 tokens each, and the text of the author.
    assert (done.spent.attempts, done.spent.tokens) == (18, 2300)
    (need,) = pocket.aside.values()
    assert need.tokens == 18 * 1000 + 2000
    assert need.cost_usd == pytest.approx(0.28)
    assert pocket.ended[0][1] == 2300
    report = json.loads((tmp_path / "work" / "proposal.json").read_text())
    assert (report["level"], report["teacher"]) == ("tested-isolated", "teacher")
    assert (tmp_path / "work" / report["skill"] / "SKILL.md").read_text() == SKILL
    assert len(author.asked) == 1
    # Again it is only read.
    again, author, _ = run(tmp_path)
    assert (again, author.asked) == (done, [])


def test_a_student_that_does_not_need_the_skill_gets_none(
    tmp_path: Path, classroom: Classroom
) -> None:
    classroom.solves = lambda task, text, run: True
    done, _, _ = run(tmp_path)
    assert isinstance(done, NotReached)
    assert "without the skill" in done.reason
    assert not (tmp_path / "work" / "proposal.json").exists()


@pytest.mark.parametrize(
    "solves",
    [
        # One lucky run, two of three at one example, and all runs at all examples but one.
        lambda task, text, run: bool(text) and task == KNOWN and run == 1,
        lambda task, text, run: bool(text) and (task != KNOWN or run < 3),
        lambda task, text, run: bool(text) and task == KNOWN,
    ],
)
def test_less_than_every_run_at_every_example_is_not_enough(
    tmp_path: Path, classroom: Classroom, solves: Solves
) -> None:
    classroom.solves = solves
    done, author, _ = run(tmp_path, *[SKILL] * 3)
    assert isinstance(done, NotReached)
    assert (done.rounds, len(author.asked)) == (3, 3)
    assert "still fails" in done.reason


def test_the_author_hears_only_counts_of_the_examples_it_does_not_know(
    tmp_path: Path, classroom: Classroom
) -> None:
    first = SKILL.replace("RECIPE", "Hint")
    done, author, _ = run(tmp_path, first, SKILL)
    assert isinstance(done, Distilled)
    assert done.rounds == 2
    # The runs without the skill are not made again.
    assert [with_bare for _, with_bare in classroom.trials] == [True, False]
    assert done.spent.attempts == 18 + 9
    second = author.asked[1]
    assert second.before == first
    assert second.faults == (
        "at the example that you know 3 of 3 runs failed", f"last words of {KNOWN}",
        *["at an example that you do not know 3 of 3 runs failed"] * 2,
    )  # fmt: skip
    assert not any(task in str(second.faults) for task in OTHERS)


@pytest.mark.parametrize(
    ("text", "fault"),
    [
        (SKILL + f"\n```python\n{SOLUTION}```\n", "a part of the solution"),
        (SKILL + "\nThe answer is: έτοιμο με όλα\n", ""),
        (SKILL.replace("---\nname", "name"), "does not start with a header"),
        (SKILL + f"\nAsk {SOMEBODYS_HOME}/notes first.\n", "a home folder"),
        (SKILL + "\nΡώτα τον Οδυσσέα.\n", "private to the person"),
        (SKILL + "word " * 4000, "more than 3000 tokens"),
        ("---\nname: a\ndescription: b\n---\n", "no text"),
    ],
)
def test_a_text_that_no_student_may_see_costs_a_round_and_no_run(
    tmp_path: Path, classroom: Classroom, text: str, fault: str
) -> None:
    done, author, pocket = run(tmp_path, text, SKILL, private_words=["Οδυσσέα"])
    assert isinstance(done, Distilled)
    if not fault:
        assert done.rounds == 1
        return
    assert done.rounds == 2
    assert fault in " ".join(author.asked[1].faults)
    assert len(classroom.trials) == 1
    assert pocket.ended[0][1] == 500


def test_the_money_ends_the_work_between_two_rounds(tmp_path: Path, classroom: Classroom) -> None:
    done, author, pocket = run(tmp_path, SKILL.replace("RECIPE", "Hint"), purse=Pocket(left=25_000))
    assert isinstance(done, NotReached)
    assert (done.rounds, len(author.asked)) == (1, 1)
    assert done.reason.startswith("there is not enough for round 2: 11000 tokens are wanted")
    assert done.spent.tokens == 2300
    assert len(pocket.ended) == 1


def test_a_run_that_was_stopped_goes_on_where_it_was(tmp_path: Path, classroom: Classroom) -> None:
    class Stopped(Exception):
        pass

    def stop() -> None:
        raise Stopped

    first = SKILL.replace("RECIPE", "Hint")
    work, suite, pocket, who = tmp_path / "work", examples(tmp_path), Pocket(), student(LEARNS)
    # Stopped when the author is asked for the second time.
    author = Scripted([first])
    with pytest.raises(IndexError):
        distill(work, a_lesson(), suite, who, author, pocket, LIMITS)
    with pytest.raises(Stopped):
        distill(work, a_lesson(), suite, who, Scripted([], before=stop), pocket, LIMITS)
    # Stopped again while the students work: the author has written already.
    author = Scripted([first, SKILL])
    solves = classroom.solves

    def broken(task: str, text: str, run: int) -> bool:
        raise Stopped

    classroom.solves = broken
    with pytest.raises(Stopped):
        distill(work, a_lesson(), suite, who, author, pocket, LIMITS)
    classroom.solves = solves
    done = distill(work, a_lesson(), suite, who, author, pocket, LIMITS)
    assert isinstance(done, Distilled)
    assert [request.round for request in author.asked] == [2]
    assert done.spent.attempts == 27
    assert len(pocket.aside) == len(pocket.ended) == 2


def test_a_folder_answers_one_question_only(tmp_path: Path, classroom: Classroom) -> None:
    run(tmp_path)
    with pytest.raises(MemoryFailure, match="another question"):
        run(tmp_path, who=student("pass\n"))
    other = tmp_path / "other"
    other.mkdir()
    (other / "mine.txt").write_text("x")
    suite = tmp_path / "examples"
    with pytest.raises(MemoryFailure, match="not empty"):
        distill(other, a_lesson(), suite, student(LEARNS), Scripted([]), Pocket(), LIMITS)
    assert (other / "mine.txt").read_text() == "x"


def test_examples_that_change_meanwhile_end_the_work(tmp_path: Path, classroom: Classroom) -> None:
    def change(task: str, text: str, run: int) -> bool:
        prompt = tmp_path / "examples" / "tasks" / KNOWN / "prompt.md"
        prompt.write_text("Άλλο.\n")
        return True

    classroom.solves = change
    with pytest.raises(MemoryFailure, match="were changed meanwhile"):
        run(tmp_path)


def test_too_few_examples_or_foreign_ones_are_refused(tmp_path: Path) -> None:
    few, foreign = (KNOWN, "sum-two"), ("a-1", "a-2", "a-3")
    for ids, part in ((few, "2 examples are not enough"), (foreign, "is not among")):
        root = tmp_path / ids[0]
        examples(root, *ids)
        with pytest.raises(MemoryFailure, match=part):
            run(root)
    with pytest.raises(MemoryFailure, match=r"no \{skill\}"):
        Student({"command": ["x"]})


def test_a_skill_that_is_there_already_is_named(
    lab: Lab, tmp_path: Path, classroom: Classroom
) -> None:
    shelf = Shelf()
    (tmp_path / "old").mkdir()
    (tmp_path / "old" / "SKILL.md").write_text(SKILL.replace("sum-a-list", "add-numbers"))
    shelf.take(tmp_path, "old", skill_id="skill.add-numbers", source="built-in")
    done, _, _ = run(tmp_path, shelf=shelf, words=Words(lab.system))
    assert isinstance(done, Distilled)
    assert done.like == ["skill.add-numbers"]
    shutil.rmtree(tmp_path / "work")
    done, _, _ = run(tmp_path, shelf=Shelf(), words=Words(lab.system))
    assert isinstance(done, Distilled)
    assert done.like == []
