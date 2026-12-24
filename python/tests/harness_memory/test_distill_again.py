"""A distillation that is stopped, that runs out of money or that somebody disturbs. The real arena
runs the students, and the student and the author are scripts."""

from __future__ import annotations

import os
import signal
from pathlib import Path

import pytest
from harness_memory.distill import (
    CommandAuthor,
    Distilled,
    NotReached,
    distill,
)
from harness_memory.errors import MemoryFailure
from tests.harness_memory.distill_support import (
    KNOWN,
    LEARNS,
    LIMITS,
    SKILL,
    Pocket,
    Scripted,
    a_lesson,
    examples,
    rounds_with_students,
    run,
    student,
)


def test_the_money_ends_the_work_between_two_rounds(tmp_path: Path) -> None:
    # What a round did not use is there again for the next one.
    done, author, pocket = run(
        tmp_path, SKILL.replace("RECIPE", "Hint"),
        who=student(LEARNS, tokens=900), purse=Pocket(25_000),
    )  # fmt: skip
    assert isinstance(done, NotReached)
    assert (done.rounds, len(author.asked)) == (1, 1)
    assert done.reason.startswith("there is not enough for round 2: 11000 tokens are wanted")
    assert done.spent.tokens == 18 * 900 + 500
    assert len(pocket.ended) == 1


def test_a_run_that_was_stopped_goes_on_where_it_was(tmp_path: Path) -> None:
    class Stopped(Exception):
        pass

    def stop() -> None:
        raise Stopped

    def on_signal(*_: object) -> None:
        raise Stopped

    first = SKILL.replace("RECIPE", "Hint")
    # While this file is there, a student stops the program that leads the work, and waits.
    now = tmp_path / "now"
    stops = (
        f"if pathlib.Path({str(now)!r}).exists():\n"
        f"    os.kill({os.getpid()}, {int(signal.SIGUSR1)})\n    time.sleep(600)\n"
    )
    work, suite, pocket = tmp_path / "work", examples(tmp_path), Pocket()
    who = student(stops + LEARNS)
    # Stopped when the author is asked for the second time.
    author = Scripted([first])
    with pytest.raises(MemoryFailure, match="the author ended with 1"):
        distill(work, a_lesson(), suite, who, author, pocket, LIMITS)
    with pytest.raises(Stopped):
        distill(work, a_lesson(), suite, who, Scripted([], before=stop), pocket, LIMITS)
    # Stopped again while the students work: the author has written already.
    author = Scripted([first, SKILL])
    now.touch()
    before = signal.signal(signal.SIGUSR1, on_signal)
    try:
        with pytest.raises(Stopped):
            distill(work, a_lesson(), suite, who, author, pocket, LIMITS)
    finally:
        signal.signal(signal.SIGUSR1, before)
    now.unlink()
    done = distill(work, a_lesson(), suite, who, author, pocket, LIMITS)
    assert isinstance(done, Distilled)
    assert [request.round for request in author.asked] == [2]
    # The student that was stopped at work is counted too.
    assert done.spent.attempts == 28
    # Each round once. The two requests that were stopped may have been paid, so each of them stays
    # charged with a whole text, and what everything used is not known any more.
    names = [name for name, _ in pocket.ended]
    assert [name.partition("-")[2] for name in names] == ["1", "2-text-1", "2-text-2", "2"]
    assert sorted(names) == sorted(pocket.aside)
    assert [pocket.aside[name].tokens for name in names] == [20_000, 2000, 2000, 11_000]
    assert (done.spent.tokens, done.spent.cost_usd) == (None, None)


def test_what_was_not_settled_before_a_crash_is_settled_later(tmp_path: Path) -> None:
    class Broken(Pocket):
        def settle(self, name: str, tokens: int | None, cost_usd: float | None) -> None:
            raise OSError("killed between the result and its settlement")

    with pytest.raises(OSError, match="killed"):
        run(tmp_path, purse=Broken())
    done, author, pocket = run(tmp_path)
    assert isinstance(done, Distilled)
    assert (author.asked, rounds_with_students(tmp_path / "work")) == ([], [2])
    assert [tokens for _, tokens in pocket.ended] == [2300]
    assert run(tmp_path)[2].ended == []


def test_an_author_that_never_began_costs_nothing(tmp_path: Path) -> None:
    suite, pocket, work = examples(tmp_path), Pocket(), tmp_path / "work"
    for _ in range(2):
        with pytest.raises(MemoryFailure, match="ERR_AUTHOR_START"):
            distill(work, a_lesson(), suite, student(LEARNS), CommandAuthor(["/no/such/author"]),
                    pocket, LIMITS)  # fmt: skip
    done, _, pocket = run(tmp_path, purse=pocket)
    assert done.spent.tokens == 2300
    assert len(pocket.aside) == 1


def test_two_at_once_make_one_proposal(tmp_path: Path) -> None:
    suite, second = examples(tmp_path), Scripted([SKILL])

    def also() -> None:
        with pytest.raises(MemoryFailure, match="another process works in this folder"):
            distill(tmp_path / "work", a_lesson(), suite, student(LEARNS), second, Pocket(), LIMITS)

    first = Scripted([SKILL], before=also)
    done = distill(tmp_path / "work", a_lesson(), suite, student(LEARNS), first, Pocket(), LIMITS)
    assert isinstance(done, Distilled)
    assert (len(first.asked), second.asked) == (1, [])


def test_the_runs_prove_the_text_that_they_had(tmp_path: Path) -> None:
    run(tmp_path)
    # A word that is private since then, in another case than in the text.
    with pytest.raises(MemoryFailure, match="the skill has a word that is private"):
        run(tmp_path, private_words=["άθροισης"])
    (tmp_path / "work" / "round-1" / "skill" / "SKILL.md").write_text(SKILL + "More.\n")
    with pytest.raises(MemoryFailure, match="was changed after its runs"):
        run(tmp_path)


def test_a_folder_answers_one_question_only(tmp_path: Path) -> None:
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


def test_examples_that_change_meanwhile_end_the_work(tmp_path: Path) -> None:
    prompt = tmp_path / "examples" / "tasks" / KNOWN / "prompt.md"
    change = f"pathlib.Path({str(prompt)!r}).write_text('Άλλο.\\n')\nsolve()\n"
    with pytest.raises(MemoryFailure, match="were changed meanwhile"):
        run(tmp_path, who=student(change))
