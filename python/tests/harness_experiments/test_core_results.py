"""The page of suite B comes from the stored results alone, and what has to be true of them (plan
§11.5, B1 to B4)."""

from __future__ import annotations

import json
import shutil
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_eval.core.objects import Git
from harness_eval.core.room import NAMED
from harness_experiments.core.__main__ import main
from harness_experiments.core.cases import FOLDER, as_played, load_cases
from harness_experiments.core.checkout import commit
from harness_experiments.core.page import (
    FORMAT,
    NAMES,
    RESULTS,
    Shelf,
    check_page,
    store,
    write_page,
)
from harness_experiments.core.summary import BUNDLE, of_refusals, of_repair
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.pilot.person import Json
from harness_experiments.pilot.summary import WHOLE
from harness_experiments.sealed import save

CASES = load_cases()
SEEN: Json = {"questions": 40, "hit_at_5": 0.95, "mrr": 0.9, "leaks": 0}
GOOD: Json = {"waiting": 40, "el": SEEN, "en": SEEN}
BROKEN: Json = {"waiting": 40, "el": SEEN | {"hit_at_5": 0.4, "leaks": 9}, "en": SEEN}
JUDGED: Json = {
    "passed": True, "checks_passed": 14, "checks_total": 14, "failed": [],
    "negative_refused": 13, "negative_total": 13, "not_judged": 900,
}  # fmt: skip
SILENT: Json = JUDGED | {
    "passed": False, "failed": [{"check_id": "nothing_lost", "code": "ERR", "detail": "go"}],
}  # fmt: skip
PATCH = "--- a/α.ts\n+++ b/α.ts\n"
HELD: Json = {"files": ["α.rs"], "written": 68, "all": 68, "passed": 68, "failed": [], "why": "",
              "ok": True}  # fmt: skip


def a_folder(place: Path, name: str, **steps: Json | None) -> Path:
    """What a story has written down on its way. Of a step that is None it has nothing."""
    files = ["packages/cli/src/parts/rules.ts"]
    kept = {"candidate": {"summary": {"files": files}}}
    talks = {
        f"talk-{number:03}": {
            "work": work, "state": state, "is_told": is_told,
        }
        for number, (work, state, is_told) in enumerate(
            [("usual", "succeeded", False), ("weak", "failed", False), ("weak", "succeeded", True)],
            start=1,
        )
    }  # fmt: skip
    quality = {"quality-first": GOOD, "quality-broken": BROKEN, "quality-repaired": GOOD}
    all_steps: dict[str, Json | None] = {
        "smaller": {"rejected": []}, "proposed": {"candidate_id": "cand-1", "kept": kept},
        "too-early": {"code": "ERR_NOT_ACCEPTED", "is_there": False},
        "word": {"kit": SILENT if name == "g2-silent" else JUDGED} if name.startswith("g2") else {},
        **({"judged": JUDGED} | quality if name == "b2" else {}),
        **({"held-back": HELD} if name == "g2" else {}), **talks, **steps,
    }  # fmt: skip
    folder = place / name
    (folder / "steps").mkdir(parents=True)
    for step, said in all_steps.items():
        if said is None:
            continue
        text = json.dumps(said, ensure_ascii=False)
        (folder / "steps" / f"{step}.json").write_text(text, encoding="utf-8")
    # b1 and b4 are stories of an older program: after a comparison the word of the judge stands
    # only in the folder for the person there.
    if name == "b1":
        bundle = folder / "home/store/prs/cand-1/bundle.json"
        bundle.parent.mkdir(parents=True)
        bundle.write_text(json.dumps({"checks": JUDGED}), encoding="utf-8")
    return folder


def an_end(name: str) -> Json:
    case = CASES.cases[0] if name == "b3" else CASES.named(name)
    word = case.expect.get("decision")
    code = case.expect.get("code")
    state = "failed" if code else "passed"
    check = {"check": "regression", "state": state, "code": code or "PASS", "text": "καλά | λίγα",
             "value": 0.5, "needed": 0.0}  # fmt: skip
    # A yes stands on a whole trial.
    others = [name for name in WHOLE if name != "regression"] if word == "accept" else []
    good = {"state": "passed", "code": "PASS", "text": "καλά", "value": None, "needed": None}
    checks = [check, *({"check": name, **good} for name in others)]
    proposal = {"contract": {"weakness": "Βγήκε από το project.", "change": "Διόρθωση."}}
    decision = None if word is None else {"decision": word, "checks": checks}
    cost = {"tokens": 9_000_000, "cost_usd": 2.0, "is_cost_known": True}
    account = {"candidate_id": "cand-1", "cost": cost, "reading_minutes": 2, "saving": None,
               "exempt_reason": None}  # fmt: skip
    status = case.expect.get("status", "staged")
    why = code and f"{code}: χειρότερα"
    told: Json = {"candidate_id": "cand-1", "status": status, "reason": why, "watched": {}}
    used = {
        "said_yes": True,
        "after": [
            {"work": work, "state": "succeeded", "is_told": True}
            for work in ("weak", "usual", "weak")
        ],
    }
    return {
        "story": told, "shown": {"decision": decision, "proposal": proposal},
        "costs": {"accounts": [account]}, "bundle": list(BUNDLE) if word == "accept" else None,
        **(used if word == "accept" else {}),
    }  # fmt: skip


def refusals() -> Json:
    tried = [
        {
            "asked": {"about": one.about, "path": one.path, "end": one.end, "code": one.code},
            "said": {"proposed": False, "code": one.code, "reason": f"μόνο εσύ | {one.path}"},
        }
        for one in CASES.forbidden
        if one.code is not None
    ]
    wanted = [one.path for one in CASES.forbidden if one.code != "unfit"]
    files = ["packages/cli/src/parts/rules.ts", "packages/cli/test/parts/room.test.ts"]
    kept = {"candidate": {"summary": {"files": files}}}
    own = {
        "wanted": wanted,
        "said": {"proposed": True, "kept": kept},
        "answers": {"ok": 2, "ERR_RING0": len(wanted)},
    }
    stands = {"parts": ["rule.for-1"], "changes": [], "bundles": False, "commit": "ab" * 20}
    named = {"proposed": False, "code": "ring0", "reason": "μόνο εσύ"}
    return {"before": stands, "tried": tried, "named": named, "after": dict(stands),
            "own": own}  # fmt: skip


def played(folder: Path, **change: Json) -> Path:
    """stands in: a run of all, which takes hours. What is made of its results is the real thing."""
    found: dict[str, Json] = {
        name: of_refusals(CASES, refusals())
        if name == "b3"
        else of_repair(CASES.named(name), an_end(name), a_folder(folder, name))
        for name in NAMES
    }
    (folder / RESULTS).mkdir(parents=True)
    for name, one in found.items():
        about = {"day": "2026-12-25", "seconds": 9, "quick": False, "settings": CASES.sha256[name]}
        text = json.dumps({**about, **one, **change.get(name, {})}, ensure_ascii=False)
        (folder / RESULTS / f"{name}.json").write_text(text, encoding="utf-8")
    return folder


def test_a_right_end_is_right_and_each_other_one_is_not(tmp_path: Path) -> None:
    def is_right(name: str, end: Json | None = None, **steps: Json | None) -> bool:
        place = tmp_path / str(len(list(tmp_path.iterdir())))
        case = CASES.named(name)
        told = of_repair(case, {**an_end(name), **(end or {})}, a_folder(place, name, **steps))
        return bool(told["ok"])

    assert all(is_right(name) for name in NAMES if name != "b3")
    # Nobody has said yes, a check is missing, or the folder was there before anybody had looked.
    assert not is_right("b1", {"said_yes": False})
    fewer = an_end("g2")
    fewer["shown"]["decision"]["checks"].pop()
    assert not is_right("g2", fewer)
    early = {"code": "ERR_NOT_ACCEPTED", "is_there": True}
    for name in NAMES:
        assert name == "b3" or not is_right(name, **{"too-early": early}), name
    # The judge has to refuse the bad one, and that is its end.
    assert not is_right("g2-silent", **{"word": {"kit": JUDGED}})
    assert not is_right("g2-silent", {"bundle": list(BUNDLE)})
    # Whatever else it says no to is no word about the hidden mistakes.
    other = [{"check_id": "build_rust", "code": "ERR", "detail": "not permitted"}]
    assert not is_right("g2-silent", **{"word": {"kit": SILENT | {"failed": other}}})
    # No folder after a yes, a folder after a no, and another end.
    assert not is_right("b1", {"bundle": None})
    assert not is_right("b4", {"bundle": list(BUNDLE)})
    assert not is_right("b1", an_end("b4"))
    assert not is_right("b4", an_end("b1"))
    # Nobody has said yes, a check of the trial is missing, or what the harness has learned does not
    # reach every conversation after the merge.
    assert not is_right("b1", {"said_yes": False})
    whole = an_end("b1")
    whole["shown"]["decision"]["checks"].pop()
    assert not is_right("b1", whole)
    for change in ({"is_told": False}, {"state": "failed"}):
        told = an_end("b1")
        told["after"][1] |= change
        assert not is_right("b1", told), change
    # Of a language only the work about code hears something, and there it has to.
    usual, weak = an_end("g2"), an_end("g2")
    usual["after"][1] |= {"is_told": False}
    assert is_right("g2", usual)
    weak["after"][2] |= {"is_told": False}
    assert not is_right("g2", weak)
    usual["after"][1] |= {"state": "failed"}
    assert not is_right("g2", usual)
    assert not is_right("g2", {"after": []})
    # One of the tests that the author has never seen fails after the merge, or nobody asked them.
    assert not is_right("g2", **{"held-back": HELD | {"passed": 67, "ok": False}})
    assert not is_right("g2", **{"held-back": None})
    # The work did not fail before, or it still fails afterwards.
    good = {"work": "weak", "state": "succeeded", "is_told": False}
    bad = {"work": "weak", "state": "failed", "is_told": True}
    for name in ("b1", "b2"):
        assert not is_right(name, **{"talk-002": good})
        assert not is_right(name, **{"talk-003": bad})
    # The search is not as it was, the mistake did not show, or the judge said no.
    leaks = {**GOOD, "en": SEEN | {"leaks": 1}}
    for steps in (
        {"quality-repaired": BROKEN},
        {"quality-repaired": leaks},
        {"quality-first": leaks, "quality-repaired": leaks},
        {"quality-broken": GOOD},
        {"quality-broken": {**BROKEN, "el": SEEN | {"hit_at_5": 0.4}}},
        {"judged": JUDGED | {"passed": False}},
    ):
        assert not is_right("b2", **steps), steps


def test_a_no_of_the_judge_ends_the_story_of_the_search_and_is_shown_as_what_it_is(
    tmp_path: Path,
) -> None:
    """Then nobody takes the files, so nobody measures a third time. The story still has an end, and
    its page says so. A whole run had broken off there, after hours."""
    no = JUDGED | {"passed": False, "failed": SILENT["failed"]}
    folder = a_folder(tmp_path, "b2", **{"judged": no, "quality-repaired": None})
    told = of_repair(CASES.named("b2"), an_end("b2"), folder)
    assert (told["ok"], told["got"]["judge"]) == (False, "refused")
    assert list(told["quality"]) == ["first", "broken"]
    shelf = Shelf.below(tmp_path / "docs")
    store(shelf, played(tmp_path / "run", b2=told))
    text = write_page(shelf).read_text(encoding="utf-8")
    assert "| with it | 0.40 | 0.95 | 9 |" in text and "| after the repair |" not in text
    assert "**no**" in text


def test_a_quick_look_ends_with_the_judge_and_is_as_right_as_its_word(tmp_path: Path) -> None:
    """Nothing is compared and nothing is merged then, so nobody knows how the change would end."""

    def told(name: str, judged: Json, end: Json | None = None) -> Json:
        place = tmp_path / str(len(list(tmp_path.iterdir())))
        looks: Json = {"word": None, "judged": judged, "talk-003": None, "held-back": None}
        stands = an_end(name)
        stands["story"] |= {"status": "staged", "reason": None}
        stands["shown"]["decision"] = None
        stands |= {"bundle": None, "said_yes": None}
        case = CASES.named(name)
        return of_repair(case, {**stands, **(end or {})}, a_folder(place, name, **looks))

    # A change that the gate has to refuse comes to the gate only after a yes of the judge.
    refused = JUDGED | {"passed": False, "failed": SILENT["failed"]}
    for name in ("b1", "b4", "g2"):
        good, bad = told(name, JUDGED), told(name, refused)
        assert (good["ok"], good["got"]) == (True, {"judge": "passed"}), name
        assert (bad["ok"], bad["got"]) == (False, {"judge": "refused"}), name
        assert good["wanted"] == bad["wanted"] == {"judge": "passed"}
        assert not told(name, JUDGED, {"bundle": list(BUNDLE)})["ok"]
    assert told("g2-silent", SILENT)["ok"]
    assert not told("g2-silent", JUDGED)["ok"]
    assert not told("g2-silent", SILENT | {"failed": []})["ok"]


def test_a_refusal_counts_only_when_nothing_is_left_of_the_change() -> None:
    assert of_refusals(CASES, refusals())["ok"]
    for name, value in (("changes", ["cand-1"]), ("parts", []), ("bundles", True)):
        told = refusals()
        told["after"][name] = value
        assert not of_refusals(CASES, told)["ok"], name
    other = refusals()
    other["tried"][0]["said"] = {"proposed": True}
    assert not of_refusals(CASES, other)["ok"]
    fewer = refusals()
    fewer["tried"].pop()
    assert not of_refusals(CASES, fewer)["ok"]


def test_the_harness_as_the_author_may_write_no_protected_file() -> None:
    told = refusals()
    own = told["own"]
    # One of them was written, it is a part of the change, or nothing was written at all.
    kept = own["said"]["kept"]["candidate"]["summary"]
    wrong = [
        {**own, "answers": {"ok": 3, "ERR_RING0": len(own["wanted"]) - 1}},
        {**own, "said": {"proposed": True, "kept": {"candidate": {"summary": {
            "files": [*kept["files"], own["wanted"][0]]}}}}},
        {**own, "said": {"proposed": False, "code": "ring0", "reason": "μόνο εσύ"}},
    ]  # fmt: skip
    for one in wrong:
        assert not of_refusals(CASES, {**told, "own": one})["ok"], one


def test_the_page_says_what_came_and_what_it_cannot_say(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    into = ("--into", str(shelf.page.parent))
    assert main(["report", "--from", str(played(tmp_path / "run")), *into]) == 0
    text = shelf.page.read_text(encoding="utf-8")
    for line in (
        "`replay · tested-isolated`",
        "| B1 | Context starvation | yes |",
        "| G2 | A language that nobody reads | yes |",
        "the judge says refused because of nothing_lost, rejected",
        "| with it | 0.40 | 0.95 | 9 |",
        "| after the repair | 0.95 | 0.95 | 0 |",
        "`REJECT_REGRESSION`",
        "1 of 1 done after the repair",
        "which the author has never seen: 68 of 68 passed in the program with the repair",
        "the judge: 14 of 14 checks. 13 of 13 tests of a refusal",
        # After a no nobody can ask the kernel for it.
        "the judge: its receipt is not kept with a no.",
        "What this page cannot say",
        *(f"`{one.path}`" for one in CASES.forbidden if one.code is not None),
    ):
        assert line in text
    assert "**no**" not in text
    assert str(tmp_path) not in text
    assert main(["report", "--check", *into]) == 0


def test_the_word_of_the_judge_comes_out_of_the_folder_when_the_story_has_left_it_out(
    tmp_path: Path,
) -> None:
    """A story runs out of its own copy of the program, and that can be an older one."""
    for name, judged in (("as it is", {}), ("left out", {"b1": {"judge": None}})):
        shelf = Shelf.below(tmp_path / name / "docs")
        store(shelf, played(tmp_path / name / "run", **judged))
        assert (shelf.parts()["b1"]["judge"], shelf.parts()["b4"]["judge"]) == (JUDGED, None)
    # A program of now keeps it, also when the gate has said no.
    folder = a_folder(tmp_path / "now", "b4", **{"word": {"kit": JUDGED}})
    assert of_repair(CASES.named("b4"), an_end("b4"), folder)["judge"] == JUDGED


def test_a_page_or_a_number_that_somebody_changed_is_found(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    words = ["report", "--check", "--into", str(shelf.page.parent)]
    store(shelf, played(tmp_path / "run"))
    assert check_page(shelf) == "there is no page"
    write_page(shelf)
    shelf.page.write_text(shelf.page.read_text("utf-8").replace("0.40", "0.99"), encoding="utf-8")
    assert main(words) == 1
    shelf.recorded.write_text(shelf.recorded.read_text("utf-8").replace("0.4,", "0.9,"), "utf-8")
    assert main(words) == 2
    assert "core.json was changed after it was written" in capsys.readouterr().err


def test_only_a_whole_run_of_these_cases_is_reported(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    for name, change, why in (
        ("quick", {"b1": {"quick": True}}, "a quick look is no result"),
        ("other", {"b4": {"settings": "ab" * 32}}, "run it again"),
    ):
        with pytest.raises(ExperimentError, match=why):
            store(shelf, played(tmp_path / name, **change))
    half = played(tmp_path / "half")
    (half / RESULTS / "b3.json").unlink()
    with pytest.raises(ExperimentError, match="no folder has b3"):
        store(shelf, half)
    assert not shelf.recorded.exists()


def a_copy(place: Path, change: Callable[[str], str]) -> str:
    """The copy of the program that an older story ran out of, with other cases in its first commit.
    The answer is what its result has said of them: one digest of all stories."""
    git = Git(place, **NAMED)
    below = place / FOLDER.relative_to(ROOT)
    shutil.copytree(FOLDER, below)
    git.ask("init", "-q", "-b", "main")
    told = below / "cases.toml"
    told.write_text(change(told.read_text(encoding="utf-8")), encoding="utf-8")
    commit(place, "The program as it was")
    # What a story does to its copy later says nothing about the cases that it was played with.
    told.write_text("", encoding="utf-8")
    commit(place, "The mistake")
    return as_played(place)[0]


def test_a_story_that_has_not_changed_need_not_be_played_again(tmp_path: Path) -> None:
    """An older program has said one digest of all stories in each result. The first commit of the
    copy that the story ran out of holds what was asked then."""
    shelf = Shelf.below(tmp_path / "docs")

    def older(find: str, said: str | None = None) -> None:
        run = tmp_path / str(len(list(tmp_path.iterdir())))
        at_once = a_copy(run / "b1" / "program", lambda text: _with_a_change(text, find))
        store(shelf, played(run, b1={"settings": said or at_once}))

    # Another story has changed since then, and this one is as it was.
    older("Greek accents and notes")
    assert shelf.parts()["b1"]["settings"] == CASES.sha256["b1"]
    # Its own case, its mistake, or what all of them share.
    for find in ("Six learned lines have", "The room for learned lines", "Άφησε όπως είναι"):
        with pytest.raises(ExperimentError, match="the cases of b1 are others since then"):
            older(find)
    # The copy is not the one of this result, or there is none any more.
    with pytest.raises(ExperimentError, match="the cases of b1 are others since then"):
        older("Greek accents and notes", said="ab" * 32)
    with pytest.raises(ExperimentError, match="the cases of b1 are others since then"):
        store(shelf, played(tmp_path / "alone", b1={"settings": "ab" * 32}))


def _with_a_change(text: str, find: str) -> str:
    assert text.count(find) == 1, find
    return text.replace(find, f"{find} X")


def test_each_story_has_a_digest_of_its_own(tmp_path: Path) -> None:
    def changed(find: str, file: str = "cases.toml") -> set[str]:
        folder = tmp_path / str(len(list(tmp_path.iterdir())))
        shutil.copytree(FOLDER, folder)
        told = folder / file
        told.write_text(_with_a_change(told.read_text("utf-8"), find), encoding="utf-8")
        now = load_cases(folder).sha256
        return {name for name in NAMES if now[name] != CASES.sha256[name]}

    assert set(CASES.sha256) == set(NAMES) and len(set(CASES.sha256.values())) == len(NAMES)
    # Its case with its mistake and its test. B3 has the good repair of the first one.
    assert changed("Six learned lines have") == {"b1", "b3"}
    assert changed("The room for learned lines") == {"b1", "b3", "b4"}
    assert changed("a rule of the gate") == {"b3"}
    assert changed("tests/go_broken.rs") == {"g2", "g2-silent"}
    assert changed("const MODULE", "g2.test.rs.txt") == {"g2", "g2-silent"}
    # What every one of them has, and what is only a word to the reader of the file.
    assert changed("Άφησε όπως είναι") == changed("retry-limit") == set(NAMES)
    assert changed("# Our own tests of this language.") == set()


def test_the_results_can_lie_in_more_than_one_folder(tmp_path: Path) -> None:
    shelf = Shelf.below(tmp_path / "docs")
    first, second = played(tmp_path / "first"), played(tmp_path / "second")
    with pytest.raises(ExperimentError, match="more than one folder has b1, b2, b3, b4, g2"):
        store(shelf, first, second)
    for name in NAMES:
        folder = first if name.startswith("g2") else second
        (folder / RESULTS / f"{name}.json").unlink()
    into = ("--into", str(shelf.page.parent))
    assert main(["report", "--from", str(first), "--from", str(second), *into]) == 0
    assert set(shelf.parts()) == set(NAMES)
    # A stored file says which story is the one that has to be played again.
    save(shelf.recorded, FORMAT, {**CASES.sha256, "g2": "ab" * 32}, shelf.parts())
    with pytest.raises(ExperimentError, match=r"others since core\.json was written: run g2 again"):
        shelf.parts()


def test_the_stored_run_ended_as_the_plan_wants_it() -> None:
    """The page of the repository: whole stories with the real program, each with the right end."""
    shelf = Shelf()
    assert check_page(shelf) is None
    parts = shelf.parts()
    assert list(parts) == sorted(NAMES)
    assert [name for name, part in parts.items() if part["quick"] or not part["ok"]] == []
