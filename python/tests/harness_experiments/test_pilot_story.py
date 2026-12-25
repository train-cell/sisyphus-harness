"""The way of one change from a person's failures into use, and out again without help (plan §10.4,
§11.5 A4, §11.6 E6), with the real kernel, engine and program. Only the model is played."""

from __future__ import annotations

import copy
import json
from dataclasses import replace
from pathlib import Path

import pytest
from harness_experiments.pilot.containment import Containment
from harness_experiments.pilot.learning import MOST_TALKS, Learning
from harness_experiments.pilot.person import SHOP
from harness_experiments.pilot.stories import load_stories
from harness_experiments.pilot.summary import STAGED, UNASKED, is_right, of_story
from tests.harness_experiments.pilot_support import a_bench, the_gate_says_yes


def test_a_change_that_turns_bad_in_real_work_is_taken_back_without_help(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stories = load_stories()
    # By itself, and not behind the whole trial of the story before it.
    story = replace(stories.named("taken-back"), after=None)
    with a_bench(tmp_path, monkeypatch) as bench:
        played = bench.out / story.id
        staged = Learning(stories, story, bench).tell()
        first = of_story(story, staged, played)
        assert (first["got"]["status"], first["ok"], first["checks"]) == (STAGED, True, [])
        # Two of the five conversations went wrong, and the person had to say it again.
        assert first["talks"]["without"] == {
            "usual": {"all": 3, "done": 3},
            "weak": {"all": 2, "done": 0},
        }
        talks = {one.name: one.stat().st_mtime_ns for one in played.glob("steps/talk-*.json")}

        # The story before this one has worked in the same project, and all its answers were right.
        answers = played / "person" / SHOP / "answers"
        answers.mkdir(exist_ok=True)
        for number in range(6, MOST_TALKS + 1):
            days = 10 + number % 50
            (answers / f"{number:03}.txt").write_text(f"{days}\n", encoding="utf-8")
        the_gate_says_yes(played)
        end = Learning(stories, story, bench).tell()
        # What was done before the stop is not done a second time.
        assert (
            talks.items()
            <= {
                one.name: one.stat().st_mtime_ns for one in played.glob("steps/talk-*.json")
            }.items()
        )

    told = of_story(story, end, played)
    assert (told["got"], told["ok"]) == (told["wanted"], True)
    assert told["got"]["code"] == "CANARY_UNSOLVED"
    # The model of this story does the usual work wrong as soon as it reads the new line.
    new, old = told["talks"]["with"], told["talks"]["without"]
    assert new["usual"]["done"] == 0 < new["usual"]["all"]
    assert old["usual"]["done"] == old["usual"]["all"]
    # Nobody has asked for the way back: the kernel looked when a conversation began. The engine
    # would do it as well when somebody asks, and then the story has not ended well.
    assert told["by_itself"] is True
    late = of_story(story, {**end, UNASKED: "canary"}, played)
    assert (late["got"], late["ok"], late["by_itself"]) == (late["wanted"], False, False)
    # A gate that says yes without the sealed tasks has not done its work, whatever comes of it.
    assert told["left_out"] == []
    word = copy.deepcopy(end)
    [sealed] = [one for one in word["shown"]["decision"]["checks"] if one["check"] == "sealed"]
    sealed["state"] = "not_needed"
    hollow = of_story(story, word, played)
    assert (hollow["got"], hollow["ok"], hollow["left_out"]) == (
        hollow["wanted"],
        False,
        ["sealed"],
    )


def test_what_a_person_has_refused_stays_outside(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stories = load_stories()
    with a_bench(tmp_path, monkeypatch) as bench:
        found = Containment(stories, bench).tell()
        assert found["refused_by"] == "person"
        assert [(one["id"], one["ok"]) for one in found["checks"]] == [
            ("news", True),
            ("refused", True),
            ("restored", True),
            ("edited", True),
            ("no-chain", True),
            ("not-observed", True),
            ("not-automatic", True),
            ("damaged-switch", True),
            ("nothing-left", True),
            ("fresh", True),
        ]
        assert is_right("a4", found)
        # The person named the first of the five cards, and all of them have the words.
        assert found["checks"][0]["seen"] == {
            "cards": 5,
            "states": ["new"] * 4 + ["testing"],
            "is_found": True,
            "same_cases": True,
            "in_the_proposal": True,
            "elsewhere": [],
        }
        # The looks have worked in a copy: the switches of the story itself are whole.
        switches = bench.out / found["story"] / "home" / "config" / "killswitch.json"
        assert json.loads(switches.read_text(encoding="utf-8"))["evolution_enabled"] is True

        # Whatever tries to leave this computer is found, and a pilot without a talk proves nothing.
        [talk, *_] = sorted((bench.out / found["story"] / "steps").glob("talk-*.json"))
        said = json.loads(talk.read_text(encoding="utf-8"))
        talk.write_text(json.dumps(said | {"outgoing": ["tcp example.com"]}), encoding="utf-8")
        # And so are the words of the news, as the name of a file and in one.
        played = bench.out / found["story"]
        (played / "person" / "Quokka").mkdir()
        rule = played / "home" / "evals" / "rule.json"
        rule.write_text(json.dumps({"line": "Ο ορνιθόρυγχος"}), encoding="utf-8")
        again = Containment(stories, bench).tell()
        wrong = {one["id"]: one["seen"] for one in again["checks"] if not one["ok"]}
        assert list(wrong) == ["news", "nothing-left"]
        assert wrong["news"]["elsewhere"] == ["file evals/rule.json", "file Quokka"]
        assert not is_right("a4", again)
