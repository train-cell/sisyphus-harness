"""A good run becomes a skill only when the cheaper model does every example three times with it,
and does not do that without it (§9.4). Teacher, author and students are scripts here."""

from __future__ import annotations

import json
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.task import load_suite
from harness_memory.curator import Shelf, Words
from harness_memory.curator.desk import DEFAULTS
from harness_memory.distill import (
    CommandAuthor,
    Distilled,
    NotReached,
    Student,
    Tally,
    Trial,
    distill,
)
from harness_memory.distill.__main__ import main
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
    program,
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


def in_the_arena(root: Path, name: str, code: str, *, with_bare: bool, tokens: int = 1000) -> Trial:
    """One run at one example."""
    suite, skill, folder = root / "suite", root / "skill", root / name
    if not suite.exists():
        make_suite(suite, KNOWN)
        skill.mkdir()
        (skill / "SKILL.md").write_text(SKILL)
    folder.mkdir(exist_ok=True)
    return run_trial(
        folder, load_suite(suite), student(code), skill,
        repeat=1, seed=1, with_bare=with_bare, tokens=tokens,
    )  # fmt: skip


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
    # To write into the skill is refused. Who forces it wins nothing for the ones after it.
    write = "(place / 'SKILL.md').write_text('x')\nsolve()\n"
    tried = in_the_arena(tmp_path, "tried", write, with_bare=False)
    assert tried.with_skill == (Tally(KNOWN, 0, 1),)
    for number, force in enumerate(
        (
            "(place / 'SKILL.md').chmod(0o600)\n" + write,
            "place.chmod(0o700)\n(place / 'n').touch()\n",
        )
    ):
        for _ in range(2):
            with pytest.raises(MemoryFailure, match="changed the skill"):
                in_the_arena(tmp_path, f"spoil-{number}", force, with_bare=False)
    assert (tmp_path / "skill" / "SKILL.md").read_text() == SKILL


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
        "at the example that you know 3 of 3 runs failed", *["last words"],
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
    # Each round once. The two requests that were stopped may have been paid, so each of them stays
    # charged with a whole text, and what everything used is not known any more.
    names = [name for name, _, _ in pocket.ended]
    assert [name.partition("-")[2] for name in names] == ["1", "2-text-1", "2-text-2", "2"]
    assert sorted(names) == sorted(pocket.aside)
    assert [pocket.aside[name].tokens for name in names] == [20_000, 2000, 2000, 11_000]
    assert (done.spent.tokens, done.spent.cost_usd) == (None, None)


def test_what_was_not_settled_before_a_crash_is_settled_later(
    tmp_path: Path, classroom: Classroom
) -> None:
    class Broken(Pocket):
        def settle(self, name: str, tokens: int | None, cost_usd: float | None) -> None:
            raise OSError("killed between the result and its settlement")

    with pytest.raises(OSError, match="killed"):
        run(tmp_path, purse=Broken())
    done, author, pocket = run(tmp_path)
    assert isinstance(done, Distilled)
    assert (author.asked, len(classroom.trials)) == ([], 1)
    assert [tokens for _, tokens, _ in pocket.ended] == [2300]
    assert run(tmp_path)[2].ended == []


def test_an_author_that_never_began_costs_nothing(tmp_path: Path, classroom: Classroom) -> None:
    suite, pocket, work = examples(tmp_path), Pocket(), tmp_path / "work"
    for _ in range(2):
        with pytest.raises(MemoryFailure, match="ERR_AUTHOR_START"):
            distill(work, a_lesson(), suite, student(LEARNS), CommandAuthor(["/no/such/author"]),
                    pocket, LIMITS)  # fmt: skip
    done, _, pocket = run(tmp_path, purse=pocket)
    assert done.spent.tokens == 2300
    assert len(pocket.aside) == 1


def test_two_at_once_make_one_proposal(tmp_path: Path, classroom: Classroom) -> None:
    suite, second = examples(tmp_path), Scripted([SKILL])

    def also() -> None:
        with pytest.raises(MemoryFailure, match="another process works in this folder"):
            distill(tmp_path / "work", a_lesson(), suite, student(LEARNS), second, Pocket(), LIMITS)

    first = Scripted([SKILL], before=also)
    done = distill(tmp_path / "work", a_lesson(), suite, student(LEARNS), first, Pocket(), LIMITS)
    assert isinstance(done, Distilled)
    assert (len(first.asked), second.asked) == (1, [])


def test_the_runs_prove_the_text_that_they_had(tmp_path: Path, classroom: Classroom) -> None:
    run(tmp_path)
    # A word that is private since then, in another case than in the text.
    with pytest.raises(MemoryFailure, match="the skill has a word that is private"):
        run(tmp_path, private_words=["άθροισης"])
    (tmp_path / "work" / "round-1" / "skill" / "SKILL.md").write_text(SKILL + "More.\n")
    with pytest.raises(MemoryFailure, match="was changed after its runs"):
        run(tmp_path)


def test_a_proposal_says_where_it_comes_from_and_who_tried_it(
    tmp_path: Path, classroom: Classroom
) -> None:
    # `allow_live` alone makes no model out of a script.
    done, _, _ = run(tmp_path, who=student(LEARNS, allow_live=True))
    assert isinstance(done, Distilled)
    assert done.level == "tested-isolated"
    report = json.loads((tmp_path / "work" / "proposal.json").read_text())
    assert report["origin"] == done.origin == {
        "kind": "harness", "run_id": "run-1", "lesson_sha256": a_lesson().sha256,
        "from_outside": ["network"],
    }  # fmt: skip
    assert (report["student"]["version"], report["student"]["model_id"]) == ("1.0.0", "small")
    assert {len(report[name]) for name in ("suite_sha256", "journal_sha256", "sha256")} == {64}
    # Nobody looked for skills that are alike, and that is not the same as none.
    assert report["like"] is None
    # The other part of the word: a route that the person has written down (docs/guides/ARENA.md).
    route = {"terms_url": "https://example.com/terms", "read_on": "2026-12-01", "allows": "it"}
    live = student(LEARNS, allow_live=True)
    assert Student({**live.arm, "permitted_route": route}, allow_live=True).level == "live"
    assert Student({**live.arm, "permitted_route": route}).level == "tested-isolated"


def test_the_author_hears_nothing_private_that_a_student_said(
    tmp_path: Path, classroom: Classroom
) -> None:
    classroom.last_words = f"I looked at {SOMEBODYS_HOME}/x and asked την Πηνελόπη"
    _, author, _ = run(
        tmp_path, SKILL.replace("RECIPE", "Hint"), SKILL, private_words=["Πηνελόπης"]
    )
    said = " ".join(author.asked[1].faults)
    assert "left out: it has a home folder, a word that is private to the person" in said
    assert SOMEBODYS_HOME not in said
    assert "Πηνελόπη" not in said


def test_a_student_that_the_arena_refuses_is_refused_before_anybody_is_paid(
    tmp_path: Path, classroom: Classroom
) -> None:
    good = student(LEARNS).arm
    foreign = {**good, "command": ["codex", "exec", "{skill}"]}
    unnamed = {name: value for name, value in good.items() if name != "version"}
    for number, (arm, part) in enumerate(((unnamed, "no recorded version"), (foreign, "codex"))):
        root = tmp_path / str(number)
        author, pocket = Scripted([SKILL]), Pocket()
        with pytest.raises(MemoryFailure, match=part):
            distill(root / "work", a_lesson(), examples(root), Student(arm), author, pocket, LIMITS)
        assert (author.asked, pocket.aside) == ([], {})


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
    assert [path.name for path in other.iterdir()] == ["mine.txt"]
    # The beginning of a question that a kill has left is no foreign file.
    begun = tmp_path / "begun"
    begun.mkdir()
    (begun / "question.new").write_text("{")
    done = distill(begun, a_lesson(), suite, student(LEARNS), Scripted([SKILL]), Pocket(), LIMITS)
    assert isinstance(done, Distilled)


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
    # The known example under other names is no other example.
    make_suite(tmp_path / "same" / "examples", *TASKS)
    with pytest.raises(MemoryFailure, match="are the same task"):
        run(tmp_path / "same")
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


def test_the_program_looks_at_the_skills_of_a_home(
    lab: Lab, tmp_path: Path, classroom: Classroom, capsys: pytest.CaptureFixture[str]
) -> None:
    ours = next(path for path in sorted(DEFAULTS.iterdir()) if (path / "SKILL.md").is_file())
    text = (ours / "SKILL.md").read_text()
    classroom.solves = lambda task, given, run: given == text
    command = program(tmp_path / "all", LEARNS, text=text)
    assert main([*command[3:], "--app-home", str(lab.home)]) == 0
    assert json.loads(capsys.readouterr().out)["like"] == [f"skill.{ours.name}"]
