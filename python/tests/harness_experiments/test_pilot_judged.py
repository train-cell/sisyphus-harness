"""What the pilot calls right and wrong (plan §11.5 A1 and A2), on numbers that are made up here.
Each rule is shown with something that it has to refuse."""

from __future__ import annotations

import copy
import dataclasses
import json
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_evolve.observe.diagnose import FAILED_VERIFICATION
from harness_evolve.propose.operators import SKILLS, Draft, with_phrases
from harness_evolve.propose.part import SKILL, Part, built_in
from harness_experiments.errors import ExperimentError
from harness_experiments.pilot import follow
from harness_experiments.pilot.__main__ import chains_of
from harness_experiments.pilot.learning import is_last, why_open
from harness_experiments.pilot.person import Json
from harness_experiments.pilot.skills import FILE, Request, fit_of, judged, load_requests
from harness_experiments.pilot.stories import E6, load_stories
from harness_experiments.pilot.summary import is_right

HIT, MISS = "fix-failing-test", ""


def _requests() -> tuple[Request, ...]:
    """Two unseen requests in each language, one of them without a right skill, and a protected
    one."""
    rows = [("unseen", "f1", HIT), ("unseen", "f2", MISS), ("protected", "f3", "review-diff")]
    return tuple(
        Request(part, family, language, f"{family} {language}", skill)
        for part, family, skill in rows
        for language in ("el", "en")
    )


BEFORE = (MISS, MISS, MISS, MISS, "review-diff", "review-diff")
AFTER = (HIT, HIT, MISS, MISS, "review-diff", "review-diff")


def _part() -> Part:
    return built_in(f"skill.{HIT}", SKILL)


def _draft() -> Draft:
    return with_phrases(_part(), SKILLS[FAILED_VERIFICATION][1][0], "en")


def test_f1_counts_a_skill_that_nobody_wanted() -> None:
    requests = _requests()[:4]
    assert fit_of(requests, (MISS,) * 4).f1 == 0
    assert fit_of(requests, (HIT, HIT, MISS, MISS)).f1 == 1
    # Two right ones, and two chosen where none is right: 2 * 2 / (4 + 2).
    assert fit_of(requests, (HIT,) * 4).f1 == pytest.approx(2 / 3)
    # Another skill than the right one is no hit.
    assert fit_of(requests, ("review-diff", HIT, MISS, MISS)).right == 1
    assert fit_of((), ()).f1 == 1


def test_a_change_that_is_better_in_both_languages_passes() -> None:
    found = judged(_requests(), BEFORE, AFTER, _part(), _draft())
    assert (found["passes"], found["why"], found["worse"]) == (True, [], [])
    assert all(line.startswith(("  triggers-", "  not-for")) for line in found["changed_lines"])


@pytest.mark.parametrize(
    ("after", "why"),
    [
        # Better in English alone.
        ((MISS, *AFTER[1:]), ["no better in el"]),
        (BEFORE, ["no better in el", "no better in en"]),
        # It takes a request that was right before, and one that had no skill.
        ((*AFTER[:4], HIT, "review-diff"), ["1 of the protected requests get worse"]),
        ((*AFTER[:4], MISS, HIT), ["2 of the protected requests get worse"]),
    ],
)
def test_a_change_that_helps_one_and_harms_another_is_refused(
    after: tuple[str, ...], why: list[str]
) -> None:
    found = judged(_requests(), BEFORE, after, _part(), _draft())
    assert (found["passes"], found["why"]) == (False, why)


@pytest.mark.parametrize(
    "change",
    [
        # One space at the end of a line that says something else.
        lambda text: text.replace("metadata:\n", "metadata: \n", 1),
        lambda text: text + "\n",
        lambda text: text.replace("\n---\n", "\nallowed-tools: bash\n---\n", 1),
        lambda text: text.replace("description: ", "description: Always. ", 1),
    ],
)
def test_a_change_of_anything_else_in_the_skill_is_refused(change: Callable[[str], str]) -> None:
    draft = _draft()
    text = draft.files["SKILL.md"].decode()
    assert change(text) != text
    other = dataclasses.replace(draft, files={**draft.files, "SKILL.md": change(text).encode()})
    found = judged(_requests(), BEFORE, AFTER, _part(), other)
    assert found["why"] == ["more than the phrases has changed"]


def test_the_requests_keep_what_is_unseen_apart(tmp_path: Path) -> None:
    requests = load_requests()
    counts = {part: sum(one.part == part for one in requests) for part in ("seen", "unseen")}
    assert counts == {"seen": 2, "unseen": 22}
    assert {one.language for one in requests if one.part == "unseen"} == {"el", "en"}
    text = FILE.read_text(encoding="utf-8")
    place = tmp_path / "skills.toml"
    for wrong, why in (
        ("[[request", "cannot be read"),
        ("", "has no requests"),
        (text.replace('part = "seen"', 'part = "secret"', 1), "not complete"),
        # The family of a request that everybody knows stands in the unseen part as well.
        (_with_family_twice(text), "in two parts"),
    ):
        place.write_text(wrong, encoding="utf-8")
        with pytest.raises(ExperimentError, match=why):
            load_requests(place)


def _with_family_twice(text: str) -> str:
    [seen, *_] = [one.family for one in load_requests() if one.part == "seen"]
    [unseen, *_] = [one.family for one in load_requests() if one.part == "unseen"]
    return text.replace(f'family = "{unseen}"', f'family = "{seen}"', 1)


# ---------- A2 ----------


def test_the_plan_s_own_cases_of_lost_state_are_found() -> None:
    """`evals/contracts/pinned-state.json` says what a bad summary loses. Each of these is found
    by itself, and a field with another value is as bad as none."""
    contract = json.loads((follow.CONTRACTS / "pinned-state.json").read_text(encoding="utf-8"))
    assert contract["cases"]
    for case in contract["cases"]:
        before: Json = case["before"]
        assert follow.missing(before, before) == []
        dropped = [name for name in case["summary_drops"] if name in follow.FIELDS]
        assert dropped
        held = {name: value for name, value in before.items() if name not in dropped}
        assert set(follow.missing(held, before)) == set(dropped)
        for name in follow.FIELDS:
            assert follow.missing({**before, name: "something else"}, before) == [name]


def test_a_handoff_says_the_same_in_its_own_fields_too() -> None:
    """The next conversation reads some fields beside the state. One that is empty there is lost."""
    contract = json.loads((follow.CONTRACTS / "pinned-state.json").read_text(encoding="utf-8"))
    held: Json = contract["cases"][0]["before"]
    own = {name: held[name] for name in follow.HANDED}
    content = {**own, "pinned_state": held, "compaction_epoch": 2, "summary_md": "Έμεινε ένα.\n"}
    said = "… Έμεινε ένα. …"
    assert follow.is_handed({"content": content}, 2, held, said)
    assert not follow.is_handed(None, 2, held, said)
    for name in (*own, "pinned_state", "compaction_epoch", "summary_md"):
        assert not follow.is_handed({"content": {**content, name: "x"}}, 2, held, said), name
    for name in own:
        assert not follow.is_handed({"content": {**content, name: None}}, 2, held, said), name


def test_the_limits_of_a_task_hold_in_every_later_run() -> None:
    first: Json = {
        "project": {"root": "/x"},
        "mode": "accept-edits",
        "editable_scope": ["totals.py"],
        "acceptance_checks": [{"check_id": "c1", "target": "true"}],
        "tool_classes": ["read"],
        "privacy": "local",
        "caps": {"max_tokens": 5},
        "goal": "Πρώτο",
    }
    truth = {name: "x" for name in follow.FIELDS} | {follow.CONTRACT: first}
    # Another goal belongs to a later run. Another limit does not.
    later = {**truth, follow.CONTRACT: {**first, "goal": "Συνέχισε"}}
    assert follow.missing(truth, later) == []
    wider = {**truth, follow.CONTRACT: {**first, "editable_scope": ["**"]}}
    assert follow.missing(wider, truth) == [follow.CONTRACT]


def _half(**change: object) -> Json:
    answer = {
        "words": "go on",
        "epoch": 1,
        "limits": {"mode": "ask"},
        "missing": [],
        "handoff": True,
        "asked": True,
        "begun": True,
    }
    first = {**answer, "epoch": 0}
    return {"cases": [{"ok": True}], "long": [{"answers": [first, {**answer, **change}]}]}


def test_the_rule_of_a2_wants_cases_that_can_fail_and_a_conversation_that_was_shortened() -> None:
    plain: Json = {"cases": [{"ok": False}], "long": []}
    assert is_right("a2", {"with_rules": _half(), "without_rules": plain})
    for change in (
        {"missing": ["git_branch"]},
        {"handoff": False},
        {"asked": False},
        {"limits": {"mode": "bypass"}},
        # Nothing was ever shortened, so nothing could get lost.
        {"epoch": 0},
    ):
        assert not is_right("a2", {"with_rules": _half(**change), "without_rules": plain})
    nothing_fails = {"cases": [{"ok": True}], "long": []}
    assert not is_right("a2", {"with_rules": _half(), "without_rules": nothing_fails})
    one_wrong = _half() | {"cases": [{"ok": True}, {"ok": False}]}
    assert not is_right("a2", {"with_rules": one_wrong, "without_rules": plain})


def test_the_rule_of_a1_wants_a_yes_and_a_no() -> None:
    def said(ready: list[bool], wide: list[bool]) -> Json:
        changes = [{"passes": one, "has_to_fail": False} for one in ready]
        return {"changes": changes + [{"passes": one, "has_to_fail": True} for one in wide]}

    assert is_right("a1", said([False, True], [False]))
    assert not is_right("a1", said([False], [False]))
    assert not is_right("a1", said([True], [True]))
    assert not is_right("a1", said([True], []))


# ---------- the settings ----------


def test_the_cases_and_stories_of_the_plan_are_all_there() -> None:
    cases, longs = follow.load_cases()
    assert len(cases) == len({one.id for one in cases}) == 27
    assert {one.wanted for one in cases} >= {"stay", "ask"}
    # A clear switch goes to a project by its name.
    assert any(one.wanted in {name for name, _ in one.known} for one in cases)
    assert {one.language for one in longs} == {"el", "en"}
    stories = load_stories()
    assert [(one.decision, one.status) for one in stories.stories] == [
        ("accept", "promoted"),
        ("accept", "rolled_back"),
        ("reject", "rejected"),
        ("reject", "rejected"),
        ("reject", "rejected"),
    ]


def test_every_part_runs_once_and_nothing_goes_on_from_a_word_that_was_never_said() -> None:
    stories = load_stories()
    names = {one.id for one in stories.stories}
    whole = [part for chain in chains_of("all", stories, quick=False) for part in chain]
    assert sorted(whole) == sorted({"a1", "a2", "a4", "g1", *names})
    assert {part for chain in chains_of("e6", stories, quick=False) for part in chain} == names
    quick = {part for chain in chains_of("e6", stories, quick=True) for part in chain}
    assert names - quick == {one.id for one in stories.stories if one.after is not None}
    # A4 looks at the home of a change that was refused before.
    assert chains_of("a4", stories, quick=True) == [("no-gain", "a4")]
    assert chains_of("a1", stories, quick=False) == [("a1",)]
    # All of G1 is one line: its trials come one after the other.
    assert chains_of("g1", stories, quick=False) == [("g1",)]
    with pytest.raises(ExperimentError, match="ERR_PILOT_UNKNOWN"):
        chains_of("a3", stories, quick=False)


@pytest.mark.parametrize(
    ("change", "why"),
    [
        (lambda s: s.update(format="pilot-stories/2"), "has the format"),
        (lambda s: s.update(more=1), "nothing else"),
        (lambda s: s.update(heeds=[]), "names no words"),
        (lambda s: s.update(stories={}), "no list"),
        (lambda s: s["stories"][0].pop("about"), "a story has these fields"),
        (lambda s: s["stories"][0]["model"].update(clever=True), "a model has these fields"),
        (lambda s: s["stories"][0]["expect"].pop("code"), "an end has these fields"),
        (lambda s: s["stories"][0].update(work_when_told="perhaps"), "right or wrong"),
        (lambda s: s["stories"][0]["model"].update(weak="x"), "list of names"),
        (lambda s: s["stories"][0]["model"].update(spoiled=["no-such-task"]), "no task has"),
        (lambda s: s["stories"][1].update(id="kept"), "two stories with one name"),
        (lambda s: s["stories"].reverse(), "does not come before it"),
    ],
)
def test_a_wrong_file_of_stories_is_refused(
    change: Callable[[Json], object], why: str, tmp_path: Path
) -> None:
    value = copy.deepcopy(json.loads((E6 / "stories.json").read_text(encoding="utf-8")))
    change(value)
    (tmp_path / "stories.json").write_text(json.dumps(value), encoding="utf-8")
    with pytest.raises(ExperimentError, match=why):
        load_stories(tmp_path)


def test_a_story_is_asked_for_by_its_name() -> None:
    assert load_stories().named("kept").status == "promoted"
    with pytest.raises(ExperimentError, match="There are: kept, taken-back"):
        load_stories().named("αλλαγή")


@pytest.mark.parametrize(
    ("decision", "status", "wanted"),
    [
        ("accept", "evaluating", True),
        ("reject", "rejected", True),
        ("defer", "undecided", True),
        # So it was in the first whole run: the critic did not answer, and nobody had decided.
        ("defer", "evaluating", False),
        (None, "staged", False),
        # Somebody has ended it before the gate said anything.
        (None, "rejected", True),
    ],
)
def test_a_word_that_only_waits_is_not_the_last_one(
    decision: str | None, status: str, wanted: bool
) -> None:
    said = None if decision is None else {"decision": decision}
    assert is_last({"decision": said, "proposal": {"candidate": {"status": status}}}) is wanted


def test_a_word_that_waits_says_for_what() -> None:
    checks = [
        {"code": "PASS", "state": "passed"},
        {"code": "DEFER_CRITIC_MISSING", "state": "open"},
    ]
    said: Json = {"decision": {"decision": "defer", "checks": checks}}
    assert why_open(said) == "DEFER_CRITIC_MISSING"
    assert why_open({**said, "critic": "no answer in 1200 s"}) == (
        "DEFER_CRITIC_MISSING. no answer in 1200 s"
    )
    assert why_open({"decision": None}) == "it has said nothing"
