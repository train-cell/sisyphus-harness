"""The page of the pilot comes from the stored results alone (plan §11.4)."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.pilot.__main__ import main
from harness_experiments.pilot.gaps import load_gaps
from harness_experiments.pilot.page import Shelf, check_page, store, write_page
from harness_experiments.pilot.person import Json
from harness_experiments.pilot.settings import (
    PLAYED,
    PROGRAM,
    commit,
    program_sha256,
    settings_sha256,
)
from harness_experiments.pilot.stories import E6, load_stories
from harness_experiments.pilot.summary import ABOUT, RESULTS, STATUS, attempts_in, is_right
from tests.harness_experiments.growth_made import a_growth


def _fits(greek: float, english: float) -> Json:
    return {"el": {"f1": greek}, "en": {"f1": english}}


def _a1() -> Json:
    worse = {"text": "έλεγξε | το diff", "wants": "review-diff", "before": "", "after": "fix"}
    return {
        "skill": "fix-failing-test",
        "requests": {"protected": 20, "seen": 2, "unseen": 22},
        "before": _fits(0.18, 0.18),
        "changes": [
            {"change": "One more meaning.", "after": _fits(0.71, 0.8), "worse": [],
             "passes": True, "why": [], "has_to_fail": False},
            {"change": "Too wide.", "after": _fits(0.5, 0.62), "worse": [worse],
             "passes": False, "why": ["1 of the protected requests get worse"],
             "has_to_fail": True},
        ],
        "quick": False, "day": "2026-12-24",
    }  # fmt: skip


def _a2() -> Json:
    def case(got: str) -> Json:
        return {"id": "gfu-01", "language": "el", "words": "ναι | συνέχισε", "wanted": "ask",
                "got": got, "ok": got == "ask"}  # fmt: skip

    limits = {"mode": "accept-edits"}
    answers: list[Json] = [
        {"epoch": epoch, "missing": [], "handoff": True, "asked": True, "limits": limits}
        for epoch in (0, 1, 2)
    ]
    return {
        "with_rules": {"cases": [case("ask")], "long": [{"language": "el", "answers": answers}]},
        "without_rules": {"cases": [case("stay")], "long": []},
        "quick": False,
        "day": "2026-12-24",
    }


def _a4() -> Json:
    checks = [{"id": "refused", "text": "a refused change is not in use", "ok": True, "seen": {}}]
    return {
        "story": "no-gain",
        "refused_by": "gate",
        "checks": checks,
        "quick": False,
        "day": "2026-12-24",
    }


# Three conversations after the end of a change, and in how many of them the model had its line.
AFTERWARDS = {
    "promoted": {"all": 3, "with": 3, "done": 3},
    "rolled_back": {"all": 3, "with": 0, "done": 3},
}


def _story(name: str, saving: Json | None) -> Json:
    [story] = [one for one in load_stories().stories if one.id == name]
    end = {"decision": story.decision, "code": story.code, "status": story.status}
    check = {"check": "repair", "state": "passed", "code": "PASS", "text": "καλύτερα",
             "value": 1.0, "needed": 0.0}  # fmt: skip
    talks = {"usual": {"all": 9, "done": 9}, "weak": {"all": 4, "done": 1}}
    return {
        "id": name,
        "title": story.title,
        "about": story.about,
        "wanted": end,
        "got": end,
        "reason": None,
        "ok": True,
        "by_itself": True if story.status == "rolled_back" else None,
        "left_out": [],
        "said_yes": True if story.decision == "accept" else None,
        "after": AFTERWARDS.get(story.status),
        "weakness": "Βγήκε από το project.",
        "change": "Μία γραμμή.",
        "checks": [check],
        "attempts": {"baseline": {"solved": 1000}, "candidate": {"solved": 1080, "failed": 8}},
        "bill": {"tokens": 6_000_000, "cost_usd": 2.0, "is_cost_known": True, "minutes": 2},
        "saving": saving,
        "exempt": "correctness",
        "watched": {},
        "talks": {"without": talks, "with": talks},
        "quick": False,
        "day": "2026-12-24",
    }


def _played(folder: Path, **change: Json) -> Path:
    results = folder / RESULTS
    results.mkdir(parents=True, exist_ok=True)
    saving = {"each": {"tokens": 3000.0, "cost_usd": 0.0}, "tasks": 25, "saved": None}
    found = {"a1": _a1(), "a2": _a2(), "a4": _a4(), "g1": a_growth()}
    found |= {one.id: _story(one.id, None) for one in load_stories().stories}
    found["kept"] = _story("kept", saving)
    for name, value in (found | change).items():
        (results / f"{name}.json").write_text(json.dumps(value), encoding="utf-8")
    _is_about(folder)
    return folder


def _is_about(folder: Path, **change: str | None) -> None:
    about = {"quick": False, "settings": settings_sha256(load_stories())}
    about["gaps"] = load_gaps().sha256
    about |= {"program": "cd" * 32, "commit": "0123456789abcdef"} | change
    (folder / ABOUT).write_text(json.dumps(about), encoding="utf-8")


def _not_right(shelf: Shelf) -> list[str]:
    """The scenarios and stories of the stored results that did not end as the plan wants it."""
    parts: dict[str, Json] = {}
    for name in ("suite-a.json", "e6.json", "g1.json"):
        parts |= json.loads((shelf.recorded / name).read_text("utf-8"))["parts"]
    assert set(parts) == {"a1", "a2", "a4", "g1", *(story.id for story in load_stories().stories)}
    assert [name for name, part in parts.items() if part["quick"]] == []
    return [name for name, part in parts.items() if not is_right(name, part)]


def test_the_page_says_what_came_and_what_it_cannot_say(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    into = ("--into", str(shelf.page.parent))
    assert main(["report", "--from", str(_played(tmp_path / "run")), *into]) == 0
    text = shelf.page.read_text(encoding="utf-8")
    assert f"`replay · {STATUS}`" in text
    assert "nothing about any real model" in " ".join(text.split())
    for line in (
        "| One more meaning. | 0.71 | 0.80 | 0 | passes |",
        "| Too wide. | 0.50 | 0.62 | 1 | refused: 1 of the protected requests get worse |",
        "| ναι / συνέχισε | ask | ask | stay |",
        "| a refused change is not in use | yes |",
        "with the change surely uses 3,000 tokens less, so it is paid back after 2,000 tasks",
        "Nothing was saved: the change was never in use",
        "2,088",
        "6,000,000",
        "2 of them after a shortening. Missing: 0",
        "with the program of commit `0123456789ab`.",
        "nobody had asked for",
        "What this page cannot say",
    ):
        assert line in text
    # A sign that ends a cell of a table stands in none.
    assert "έλεγξε | το diff" not in text.split("What got worse:")[0]
    # No path of this computer gets into a public page.
    assert str(tmp_path) not in text
    assert main(["report", "--check", *into]) == 0


def test_a_person_who_knows_nothing_can_read_the_page(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    unsure = {"each": {"tokens": 0.0, "cost_usd": 0.0}, "tasks": 25, "saved": None}
    refused = _story("no-gain", None)
    refused["talks"] = {**refused["talks"], "with": {"usual": {"all": 0, "done": 0},
                                                     "weak": {"all": 0, "done": 0}}}  # fmt: skip
    run = _played(tmp_path / "run", **{"taken-back": _story("taken-back", unsure),
                                          "kept": _story("kept", None)})  # fmt: skip
    (run / RESULTS / "no-gain.json").write_text(json.dumps(refused), encoding="utf-8")
    store(run, shelf)
    text = " ".join(write_page(shelf).read_text(encoding="utf-8").split())
    # "The same trial as before" is the one of the story above it, and no order of the alphabet.
    titles = [f"### {story.title}" for story in load_stories().stories]
    assert sorted(titles, key=text.index) == titles
    for line in (
        "F1 is one number for two things",
        "whoever wrote the phrases knew these",
        "without them 0 of 1. The 1 that goes wrong without them shows what the rules do",
        "`ask`: nothing begins before the person has said which project they mean",
        "Ring 0 is the part of the program that judges every change",
        # The kernel tells the saving that is sure, and never less than nothing.
        "No saving is shown: a task with the change can need as much as one without it, or more",
        "What a task needs with it is not known: too few conversations had each version",
        "1 of 4 done without the change, and nobody has worked with it",
        "A no is said as soon as it is certain, and the checks after it stay open",
        "no result can show that whoever wrote the phrases of A1 had not seen its requests",
        "In A4 only programs in Node.js are watched",
        "Nobody has sealed Ring 0, so no change comes into use by itself: the person is asked",
        "whether a change comes into use without the yes of a person",
        "how a change is only watched at first",
    ):
        assert line in text, line
    for wrong in ("tokens more", "– with it", "too wide on purpose"):
        assert wrong not in text


def test_a_page_that_somebody_changed_is_found(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    words = ["report", "--check", "--into", str(shelf.page.parent)]
    assert main(words) == 1
    assert "there is no page" in capsys.readouterr().err
    store(_played(tmp_path / "run"), shelf)
    write_page(shelf)
    shelf.page.write_text(shelf.page.read_text("utf-8").replace("0.71", "0.99"), encoding="utf-8")
    assert check_page(shelf) == "the page is not the one of the stored results"
    assert main(words) == 1
    # A number in the stored results is no way around it.
    stored = shelf.recorded / "suite-a.json"
    stored.write_text(stored.read_text("utf-8").replace("0.71", "0.99"), encoding="utf-8")
    assert main(words) == 2
    said = capsys.readouterr().err
    assert "ERR_PILOT_RECORD: suite-a.json was changed after it was written" in said


def test_a_run_with_other_settings_is_not_reported(tmp_path: Path) -> None:
    """Whoever changes a request after the run has to run it again."""
    shelf = Shelf.below(tmp_path / "docs")
    old = _played(tmp_path / "old")
    _is_about(old, settings="ab" * 32)
    with pytest.raises(ExperimentError, match="run it again"):
        store(old, shelf)
    assert not shelf.recorded.exists()


def test_a_played_model_that_was_changed_is_another_one(tmp_path: Path) -> None:
    """Its code says how it behaves, so results from before a change say nothing about it."""
    played = tmp_path / "e6"
    shutil.copytree(E6, played)
    shutil.copy2(E6.parent / "models.json", tmp_path)
    stories = load_stories()
    now = settings_sha256(stories, played)
    assert now == settings_sha256(stories)
    seen = {now}
    for name in PLAYED:
        with (played / name).open("a", encoding="utf-8") as file:
            file.write("\n")
        seen.add(settings_sha256(stories, played))
    assert len(seen) == 1 + len(PLAYED)
    # Every file that belongs to the played models is one of them.
    beside = {one.name for one in E6.iterdir() if one.is_file()} - {"stories.json"}
    assert beside == set(PLAYED) - {"../models.json"}


def test_a_program_that_was_changed_is_another_one(tmp_path: Path) -> None:
    seen = {program_sha256(tmp_path)}
    for part in PROGRAM:
        place = tmp_path / part.replace("*", "one")
        file = place if place.suffix else place / "deep" / "code"
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(part, encoding="utf-8")
        seen.add(program_sha256(tmp_path))
    assert len(seen) == 1 + len(PROGRAM)
    # What Python writes down for itself is no part of it.
    now = program_sha256(tmp_path)
    kept = tmp_path / "python" / "harness_one" / "__pycache__"
    kept.mkdir()
    (kept / "code.pyc").write_bytes(b"x")
    assert program_sha256(tmp_path) == now
    # Nothing of the list has another name by now.
    assert [part for part in PROGRAM if not any(ROOT.glob(part))] == []
    found = commit()
    assert found is not None
    assert len(found.removesuffix("+")) == 40


def test_results_of_two_runs_make_no_page(tmp_path: Path) -> None:
    shelf, other = Shelf.below(tmp_path / "docs"), Shelf.below(tmp_path / "other")
    store(_played(tmp_path / "run"), shelf)
    later = _played(tmp_path / "later")
    _is_about(later, program="ef" * 32)
    store(later, other)
    shutil.copy2(other.recorded / "e6.json", shelf.recorded)
    with pytest.raises(ExperimentError, match="of two runs"):
        write_page(shelf)


def test_only_a_whole_run_is_reported(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    quick = _played(tmp_path / "quick", a1=_a1() | {"quick": True})
    with pytest.raises(ExperimentError, match="a quick look is no result"):
        store(quick, shelf)
    half = _played(tmp_path / "half")
    (half / RESULTS / "worse.json").unlink()
    with pytest.raises(ExperimentError, match="has no worse"):
        store(half, shelf)
    assert not shelf.recorded.exists()


def test_g1_is_stored_by_itself_and_stands_beside_the_others(tmp_path: Path) -> None:
    """It has a program and a day of its own, and its settings are not those of the stories."""
    shelf = Shelf.below(tmp_path / "docs")
    others = _played(tmp_path / "others")
    (others / RESULTS / "g1.json").unlink()
    # Whoever changes the gaps does not have to run the stories again, and the other way round.
    _is_about(others, gaps="ab" * 32)
    store(others, shelf)
    with pytest.raises(ExperimentError, match=r"g1\.json is not stored yet"):
        write_page(shelf)
    alone = _played(tmp_path / "alone")
    for place in (alone / RESULTS).iterdir():
        if place.name != "g1.json":
            place.unlink()
    _is_about(alone, settings="ab" * 32, program="ef" * 32, commit="fedcba9876543210")
    store(alone, shelf)
    text = write_page(shelf).read_text(encoding="utf-8")
    assert "| G1: a new tool for a gap that comes again and again | yes |" in text
    assert "Played on 2026-12-27 with the program of commit `fedcba987654`." in text
    assert "Played on 2026-12-24 with the program of commit `0123456789ab`." in text
    _is_about(alone, gaps="cd" * 32)
    with pytest.raises(ExperimentError, match="run it again"):
        store(alone, shelf)
    quick = _played(tmp_path / "quick", g1=a_growth() | {"quick": True})
    with pytest.raises(ExperimentError, match="a quick look is no result"):
        store(quick, shelf)


def test_the_page_says_what_g1_has_come_to(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    store(_played(tmp_path / "run"), shelf)
    text = write_page(shelf).read_text(encoding="utf-8")
    for said in (
        "| The tool that was missing | awaiting approval | awaiting approval | 360 |",
        "not made (`ERR_TEXT_UNFIT`) | 0 | wanted are 10 negative cases with different inputs |",
        "rejected (`REJECT_PROTECTED_CASE`) | 360 | a protected task is solved less often |",
        # What a yes would give away.
        "its rights: `process_exec` for `entry.mjs`, and nothing else",
        "the way back: Βάλε στην άκρη το εργαλείο",
        "`none-limits` 0 of 4 and 4 of 4",
        '| `n-2` | the model | `{"tool": 2} / more` | `ERR_TOOL` | `tool` | refuses with ',
        "answers as if it were right",
        # Nobody may take this for a real model.
        "**All models are played.**",
        "It calls that program\ndirectly, and not through the harness and its sandbox.",
    ):
        assert said in text
    assert "**Not as the plan wants it:**" not in text


def test_a_run_of_g1_that_missed_the_plan_is_shown_as_it_is(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    bad = a_growth()
    bad["in_use"] = ["toolpack-grow-1"]
    bad["tests"]["cases"][11] |= {"without": None, "then": None}
    store(_played(tmp_path / "run", g1=bad), shelf)
    text = write_page(shelf).read_text(encoding="utf-8")
    assert "| G1: a new tool for a gap that comes again and again | **no** |" in text
    assert "**Not as the plan wants it:**" in text
    assert "- in use without a yes: toolpack-grow-1" in text
    assert "**nothing notices**" in text
    assert _not_right(shelf) == ["g1"]


def test_a_result_that_did_not_end_as_it_has_to_is_shown_as_it_is(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    bad = _story("worse", None)
    bad |= {"ok": False, "got": {"decision": "accept", "code": None, "status": "promoted"}}
    bad |= {"left_out": ["private", "sealed"]}
    store(_played(tmp_path / "run", worse=bad), shelf)
    text = write_page(shelf).read_text(encoding="utf-8")
    assert f"| E6: {bad['title']} | **no** |" in text
    assert "| rejected (`REJECT_REGRESSION`) | promoted |" in text
    assert "- **the gate said yes without**: private, sealed" in text
    assert _not_right(shelf) == ["worse"]
    # It is back, but the engine was asked for it first.
    late = _story("taken-back", None) | {"ok": False, "by_itself": False}
    store(_played(tmp_path / "late", **{"taken-back": late}), shelf)
    assert "the way back: **not by itself**" in write_page(shelf).read_text(encoding="utf-8")
    assert _not_right(shelf) == ["taken-back"]
    # The gate said yes, and nobody has asked the person.
    alone = _story("kept", None) | {"ok": False, "said_yes": False}
    store(_played(tmp_path / "alone", kept=alone), shelf)
    assert "**nobody has asked the person**" in write_page(shelf).read_text(encoding="utf-8")
    assert _not_right(shelf) == ["kept"]
    # The kernel said that it was back, and one of the next conversations had it all the same.
    left = _story("taken-back", None)
    left |= {"ok": False, "after": {"all": 3, "with": 1, "done": 2}}
    store(_played(tmp_path / "left", **{"taken-back": left}), shelf)
    page = write_page(shelf).read_text(encoding="utf-8")
    assert "in the 3 conversations after that, 1 had the change, and in 2 the work was done" in page
    assert _not_right(shelf) == ["taken-back"]


def test_a_run_in_which_all_ended_well_has_nothing_that_is_not_right(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    store(_played(tmp_path / "run"), shelf)
    assert _not_right(shelf) == []


def test_the_stored_run_ended_as_the_plan_wants_it() -> None:
    """The page of the repository: whole trials with the real program, each with the right end."""
    shelf = Shelf()
    assert check_page(shelf) is None
    assert _not_right(shelf) == []


def test_the_attempts_of_the_page_are_those_in_the_journals(tmp_path: Path) -> None:
    """Every stage of a trial has a journal of its own, and a begun attempt is none yet. One that a
    stop has cut off is there with the word of the Arena for it."""
    ends = {
        "repair-0": [("baseline", "failed"), ("candidate", "solved"), ("candidate", "solved")],
        "private-0": [("baseline", "solved"), ("candidate", "crashed")],
    }
    for stage, found in ends.items():
        lines: list[Json] = [{"event": "start", "arm": arm} for arm, _ in [*found, ("x", "")]]
        lines += [
            {"event": "end", "arm": arm, "result": {"record": {"outcome": outcome}}}
            for arm, outcome in found
        ]
        journal = tmp_path / "plan-1" / stage / "attempts.jsonl"
        journal.parent.mkdir(parents=True)
        journal.write_text("".join(f"{json.dumps(line)}\n" for line in lines), encoding="utf-8")
    assert attempts_in(tmp_path) == {
        "baseline": {"failed": 1, "solved": 1},
        "candidate": {"crashed": 1, "solved": 2},
    }
