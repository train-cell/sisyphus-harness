"""`python -m harness_evolve.grow` as the command line starts it (plan §10.7): a real process, a
real kernel, the real kit, and a program in the place of the model (stands in: the model, which is
outside of us)."""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import pytest
from harness_evolve.switches import OBSERVE
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    able,
    played_answer,
    staged,
)
from tests.harness_evolve.observe.evolve_support import Call, Json, Task
from tests.harness_evolve.propose.propose_support import Desk, desk, measured
from tests.harness_memory.memory_support import PATIENCE_S

__all__ = ["desk"]
PYTHON_FOLDER = Path(__file__).parents[3]


def writer_at(folder: Path, **other: object) -> Path:
    program = (
        "import sys; "
        f"open({str(folder / 'asked.json')!r}, 'w').write(sys.stdin.read()); "
        f"print({json.dumps(played_answer())!r})"
    )
    told: Json = {
        "command": [sys.executable, "-c", program],
        "provider_id": SMALL.provider_id,
        "model_id": SMALL.model_id,
        "version": SMALL.version,
        "most_usd": 0.0,
    }
    path = folder / "writer.json"
    path.write_text(json.dumps({**told, **other}))
    return path


def command(made: Desk, writer: Path, *words: str) -> subprocess.CompletedProcess[str]:
    options = ["--app-home", str(made.home), "--writer", str(writer)]
    return subprocess.run(
        [sys.executable, "-m", "harness_evolve.grow", "grow", *options, *words],
        cwd=PYTHON_FOLDER,
        capture_output=True,
        text=True,
        timeout=PATIENCE_S,
        check=False,
    )


def test_a_greek_wish_is_answered_in_greek_and_the_result_is_one_json(
    desk: Desk, tmp_path: Path
) -> None:
    measured(desk, SMALL, "able", ABLE)
    done = command(desk, writer_at(tmp_path), "--new", "μέτρησε", "τις", "γραμμές")
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert said["outcome"] == "staged" and said["in_use"] is False
    [candidate] = staged(desk)
    assert said["candidate_id"] == candidate["candidate_id"]
    assert said["kit"]["negative_refused"] == said["kit"]["negative_total"] >= 20
    steps = done.stderr.splitlines()
    assert len(steps) == 4 and all(re.search("[α-ω]", line) for line in steps), steps
    asked = json.loads((tmp_path / "asked.json").read_text())
    assert (asked["capability"], asked["language"]) == ("μέτρησε τις γραμμές", "el")


def test_without_words_the_gap_with_the_most_occasions_is_the_one(
    desk: Desk, tmp_path: Path
) -> None:
    able(desk)
    done = command(desk, writer_at(tmp_path), "--language", "el")
    assert json.loads(done.stdout)["outcome"] == "staged", done.stderr
    asked = json.loads((tmp_path / "asked.json").read_text())
    # A gap has no language of its own, so it has the one of the person.
    assert (asked["capability"], asked["language"]) == (CAPABILITY, "el")


@pytest.mark.parametrize(
    ("language", "nothing", "again", "off"),
    [
        ("en", "no tool was missing", "a skill is enough", "evolve.observe is off"),
        ("el", "κανένα εργαλείο δεν έλειψε", "αρκεί ένα skill", "evolve.observe είναι κλειστός"),
    ],
)
def test_without_words_and_without_a_gap_the_person_reads_what_helps(
    desk: Desk, tmp_path: Path, language: str, nothing: str, again: str, off: str
) -> None:
    writer = writer_at(tmp_path)

    def said() -> Json:
        done = command(desk, writer, "--language", language)
        assert done.returncode == 0, done.stderr
        found: Json = json.loads(done.stdout)
        assert found["outcome"] == "none"
        return found

    first = said()
    assert first["code"] == "no_gap" and nothing in first["why"], first
    # With the observer off nobody can know what was missing, and that is another answer.
    desk.work.switch(OBSERVE, False)
    closed = said()
    assert closed["code"] == "no_gap" and off in closed["why"], closed
    desk.work.switch(OBSERVE)

    # The same work by hand three times (plan §10.7). A skill keeps its steps, which is less than a
    # tool (H3), so the person is told so and nothing grows.
    steps = [Call("bash", None, "shell", f"step {number}") for number in range(3)]
    for number in range(3):
        desk.work.run(f"Φτιάξε την έκδοση {number}", Task(steps))
    repeated = said()
    assert repeated["code"] == "repeat" and again in repeated["why"], repeated
    assert "Φτιάξε την έκδοση" in repeated["why"] and " 3 " in repeated["why"], repeated
    assert not (tmp_path / "asked.json").exists()
    assert staged(desk) == []


def test_a_file_that_is_wrong_is_said_before_any_trial_begins(desk: Desk, tmp_path: Path) -> None:
    able(desk)
    for other, says in (
        ({"command": ["no-such-program-here"]}, "there is no program no-such-program-here"),
        ({"command": []}, "command is a list of words"),
        ({"model_id": ""}, "model_id and version are words that are not empty"),
        ({"most_usd": -1}, "most_usd is a number from 0 on"),
        ({"key": "x"}, "writer.json has to say command, provider_id, model_id and version"),
    ):
        done = command(desk, writer_at(tmp_path, **other))
        assert (done.returncode, done.stdout) == (1, ""), other
        assert done.stderr.startswith("grow: ERR_WRITER: ") and says in done.stderr, done.stderr
    done = command(desk, tmp_path / "nothing.json", "--language", "el")
    assert done.stderr == "grow: ERR_WRITER: δεν υπάρχει το αρχείο nothing.json\n"
    (tmp_path / "list.json").write_text("[1]")
    assert "list.json has to say command" in command(desk, tmp_path / "list.json").stderr
    (tmp_path / "text.json").write_text("no JSON")
    assert "text.json does not read as JSON" in command(desk, tmp_path / "text.json").stderr
    # Nobody has said what an answer costs, and nothing may cost money.
    done = command(desk, writer_at(tmp_path, most_usd=None), "--language", "el")
    told = json.loads(done.stdout)
    assert told["code"] == "no_price" and "most_usd" in told["why"], done.stdout
    # Nothing was tried, so the right file works at once.
    done = command(desk, writer_at(tmp_path))
    assert json.loads(done.stdout)["outcome"] == "staged", done.stderr


def test_the_words_of_the_person_stand_in_no_list_of_processes(desk: Desk, tmp_path: Path) -> None:
    """The program of the model sees every process of this user, as anybody on the computer does."""
    measured(desk, SMALL, "able", ABLE)
    listed = tmp_path / "listed"
    program = (
        "import subprocess, sys; sys.stdin.read(); "
        "found = subprocess.run(['/bin/ps', '-axww', '-o', 'command='], capture_output=True); "
        f"open({str(listed)!r}, 'wb').write(found.stdout); "
        f"print({json.dumps(played_answer())!r})"
    )
    writer = writer_at(tmp_path, command=[sys.executable, "-c", program])
    words = "count the Zanzibarian rows"
    done = command(desk, writer, "--new", *words.split())
    assert json.loads(done.stdout)["outcome"] == "staged", done.stderr
    processes = [line for line in listed.read_text().splitlines() if "harness_evolve.grow" in line]
    assert processes, "the growth itself is one of them"
    assert not [line for line in processes if "anzibarian" in line]
