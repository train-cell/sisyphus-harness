"""A good run becomes a skill only when the cheaper model does every example three times with it,
and does not do that without it (§9.4). Teacher, author and students are scripts here."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from harness_eval.arena.task import load_suite
from harness_memory.curator import Shelf, Words
from harness_memory.curator.desk import DEFAULTS
from harness_memory.distill import (
    Distilled,
    NotReached,
    Student,
    Tally,
    Trial,
    distill,
    trial,
)
from harness_memory.distill.__main__ import main
from harness_memory.distill.trial import run_trial
from harness_memory.errors import MemoryFailure
from tests.harness_eval.arena.arena_kit import make_suite
from tests.harness_memory.distill_support import (
    KNOWN,
    LEARNS,
    LIMITS,
    OTHERS,
    SKILL,
    SOLUTION,
    SOMEBODYS_HOME,
    TASKS,
    Pocket,
    Scripted,
    a_lesson,
    examples,
    program,
    rounds_with_students,
    run,
    student,
    when,
)
from tests.harness_memory.memory_support import Lab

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


@pytest.mark.parametrize("judged", [trial.WITH, trial.WITHOUT])
def test_work_that_was_judged_without_a_wall_ends_the_trial(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, judged: str
) -> None:
    def on_a_computer_without_a_wall(command: list[str]) -> tuple[int, str]:
        ended = in_the_arena_itself(command)
        place = Path(command[command.index("--out") + 1], "report.json")
        report = json.loads(place.read_text())
        assert set(report["groups"]) == {trial.WITH, trial.WITHOUT}
        assert "none" not in report["groups"][judged]["isolation"]
        report["groups"][judged]["isolation"]["none"] = 1
        place.write_text(json.dumps(report))
        return ended

    in_the_arena_itself = trial.in_the_arena
    # stands in: a computer that has no wall. The arena and its report are real but for that word.
    monkeypatch.setattr(trial, "in_the_arena", on_a_computer_without_a_wall)
    with pytest.raises(MemoryFailure, match="judged without a wall") as refused:
        in_the_arena(tmp_path, "one", LEARNS, with_bare=True)
    assert refused.value.code == "ERR_TRIAL"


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
    tmp_path: Path,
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


def test_a_student_that_does_not_need_the_skill_gets_none(tmp_path: Path) -> None:
    done, _, _ = run(tmp_path, who=student("solve()\n"))
    assert isinstance(done, NotReached)
    assert "without the skill" in done.reason
    assert not (tmp_path / "work" / "proposal.json").exists()


@pytest.mark.parametrize(
    "rule",
    [
        # One lucky run, two of three at one example, and all runs at all examples but one.
        f"skill and task == {KNOWN!r} and run == 1",
        f"skill and (task != {KNOWN!r} or run < 3)",
        f"skill and task == {KNOWN!r}",
    ],
)
def test_less_than_every_run_at_every_example_is_not_enough(tmp_path: Path, rule: str) -> None:
    done, author, _ = run(tmp_path, *[SKILL] * 3, who=student(when(tmp_path, rule)))
    assert isinstance(done, NotReached)
    assert (done.rounds, len(author.asked)) == (3, 3)
    assert "still fails" in done.reason


def test_a_student_that_cannot_work_ends_it_after_one_round(tmp_path: Path) -> None:
    says = "import sys; sys.exit('ERR_ARM_NOT_READY: the settings name no model')"
    never = Student(student("").arm | {"command": [sys.executable, "-c", says, "{skill}"]})
    done, author, _ = run(tmp_path, *[SKILL] * 3, who=never)
    assert isinstance(done, NotReached)
    assert (done.rounds, len(author.asked), done.spent.attempts) == (1, 1, 18)
    assert "ERR_ARM_NOT_READY: the settings name no model" in done.reason
    assert "still fails" not in done.reason
    # The answer is kept, so the same command would only say it again.
    assert "take a new folder for --out" in done.reason


def test_a_student_that_has_asked_a_model_before_its_error_is_tried_again(tmp_path: Path) -> None:
    done, author, _ = run(tmp_path, *[SKILL] * 3, who=student("sys.exit('lost')\n"))
    assert isinstance(done, NotReached)
    assert (done.rounds, len(author.asked)) == (3, 3)
    assert "still fails" in done.reason


def test_the_author_hears_only_counts_of_the_examples_it_does_not_know(tmp_path: Path) -> None:
    first = SKILL.replace("RECIPE", "Hint")
    done, author, _ = run(tmp_path, first, SKILL)
    assert isinstance(done, Distilled)
    assert done.rounds == 2
    # The runs without the skill are not made again.
    assert rounds_with_students(tmp_path / "work") == [2, 1]
    assert done.spent.attempts == 18 + 9
    second = author.asked[1]
    assert second.before == first
    known, *said, other, last = second.faults
    assert known == "at the example that you know 3 of 3 runs failed"
    assert [words.partition(":")[0] for words in said] == ["run 1", "run 2", "run 3"]
    assert all(words.endswith("last words: έτοιμο") for words in said)
    assert other == last == "at an example that you do not know 3 of 3 runs failed"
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
    tmp_path: Path, text: str, fault: str
) -> None:
    done, author, pocket = run(tmp_path, text, SKILL, private_words=["Οδυσσέα"])
    assert isinstance(done, Distilled)
    if not fault:
        assert done.rounds == 1
        return
    assert done.rounds == 2
    assert fault in " ".join(author.asked[1].faults)
    assert rounds_with_students(tmp_path / "work") == [2]
    assert pocket.ended[0][1] == 500


def test_a_proposal_says_where_it_comes_from_and_who_tried_it(tmp_path: Path) -> None:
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


def test_the_author_hears_nothing_private_that_a_student_said(tmp_path: Path) -> None:
    # Its last words are the last ones of the program.
    words = f"I looked at {SOMEBODYS_HOME}/x and asked την Πηνελόπη"
    says = LEARNS + "else:\n    END = " + repr(json.dumps({"final_text": words})) + "\n"
    _, author, _ = run(
        tmp_path, SKILL.replace("RECIPE", "Hint"), SKILL,
        who=student(says), private_words=["Πηνελόπης"],
    )  # fmt: skip
    said = " ".join(author.asked[1].faults)
    assert "left out: it has a home folder, a word that is private to the person" in said
    assert SOMEBODYS_HOME not in said
    assert "Πηνελόπη" not in said


def test_a_student_that_the_arena_refuses_is_refused_before_anybody_is_paid(tmp_path: Path) -> None:
    good = student(LEARNS).arm
    foreign = {**good, "command": ["codex", "exec", "{skill}"]}
    unnamed = {name: value for name, value in good.items() if name != "version"}
    for number, (arm, part) in enumerate(((unnamed, "no recorded version"), (foreign, "codex"))):
        root = tmp_path / str(number)
        author, pocket = Scripted([SKILL]), Pocket()
        with pytest.raises(MemoryFailure, match=part):
            distill(root / "work", a_lesson(), examples(root), Student(arm), author, pocket, LIMITS)
        assert (author.asked, pocket.aside) == ([], {})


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


def test_a_skill_that_is_there_already_is_named(lab: Lab, tmp_path: Path) -> None:
    shelf = Shelf()
    (tmp_path / "old").mkdir()
    (tmp_path / "old" / "SKILL.md").write_text(SKILL.replace("sum-a-list", "add-numbers"))
    shelf.take(tmp_path, "old", skill_id="skill.add-numbers", source="built-in")
    done, _, _ = run(tmp_path, shelf=shelf, words=Words(lab.system))
    assert isinstance(done, Distilled)
    assert done.like == ["skill.add-numbers"]
    # The rounds are kept, and the shelf is looked at again.
    done, _, _ = run(tmp_path, shelf=Shelf(), words=Words(lab.system))
    assert isinstance(done, Distilled)
    assert done.like == []


def test_the_program_looks_at_the_skills_of_a_home(
    lab: Lab, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ours = next(path for path in sorted(DEFAULTS.iterdir()) if (path / "SKILL.md").is_file())
    text = (ours / "SKILL.md").read_text()
    command = program(tmp_path / "all", f"if skill == {text!r}:\n    solve()\n", text=text)
    assert main([*command[3:], "--app-home", str(lab.home)]) == 0
    assert json.loads(capsys.readouterr().out)["like"] == [f"skill.{ours.name}"]
