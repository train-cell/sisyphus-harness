"""The page of suite B comes from the stored results alone, and what has to be true of them (plan
§11.5, B1 to B4)."""

from __future__ import annotations

import json
import shutil
from collections.abc import Callable, Collection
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


# ---------- the stored run ----------

# So many tests of a repair have to say what the code refuses (`policy/promotion.json`).
TEN = 10
BEFORE_A_TRIAL = {"ring0", "base", "rights", "authors", "contracts", "negative"}
GATE = {*BEFORE_A_TRIAL, *WHOLE}
# What may stay open when a loss is proven.
LATER = {"cost", "private", "sealed", "critic"}
# What there is only of a change that a person has merged.
NOT_MERGED = ("bundle", "merged", "said_yes", "after")


def _is_the_repair_of_its_case(part: Json) -> None:
    """The code that the mistake broke, with the new test, and nothing else."""
    case = CASES.named(part["id"])
    assert sorted(part["files"]) == sorted([*case.paths, case.proof])
    assert part["got"] == part["wanted"]


def _the_judge_said_yes(part: Json) -> None:
    said = part["judge"]
    assert said["passed"] is True and said["failed"] == []
    assert said["checks_passed"] == said["checks_total"] > 0
    assert said["negative_refused"] == said["negative_total"] >= TEN
    # Who asks for the folder before that gets a no. Whether one lay there all the same is judged
    # while the story is played, and is not stored.
    assert part["early"] == "ERR_NOT_ACCEPTED"


def _the_work_failed_before(part: Json) -> None:
    weak = part["talks"]["without"]["weak"]
    assert weak["all"] > 0 and weak["done"] == 0


def _the_work_is_done_after_it(part: Json) -> None:
    after = part["talks"]["with"]
    assert after["weak"]["all"] > 0
    assert all(one["done"] == one["all"] for one in after.values())


def _checks_of(part: Json) -> dict[str, Json]:
    """All that the gate asks, once each, and its numbers fit its words and those of the judge."""
    checks = {one["check"]: one for one in part["checks"]}
    assert checks.keys() == GATE and len(part["checks"]) == len(GATE)
    contracts = checks["contracts"]
    assert contracts["value"] == contracts["needed"] == part["judge"]["checks_passed"]
    assert checks["negative"]["value"] == part["judge"]["negative_refused"]
    loss = checks["regression"]
    # A proven loss lies under zero. It need not be larger than the loss that would be allowed.
    assert loss["value"] < 0 if loss["state"] == "failed" else loss["value"] >= loss["needed"]
    return checks


def _b1(part: Json) -> None:
    """The mistake is seen, repaired and handed over as a whole folder that was judged."""
    _is_the_repair_of_its_case(part)
    _the_judge_said_yes(part)
    _the_work_failed_before(part)
    _the_work_is_done_after_it(part)
    checks = _checks_of(part)
    assert {(one["state"], one["code"]) for one in checks.values()} == {("passed", "PASS")}
    assert checks["cost"]["value"] <= checks["cost"]["needed"]
    # Red, then green: the old program fails more often, also when it does the same tasks again.
    tried = part["attempts"]
    for old in ("baseline", "baseline-again"):
        assert tried["candidate"].get("failed", 0) < tried[old].get("failed", 0)
    assert part["left_out"] == []
    assert part["got"] == {"decision": "accept", "code": None, "status": "promoted"}
    assert part["bundle"] == list(BUNDLE)
    changed = [line for line in part["patch"].splitlines() if line.startswith("+++ b/")]
    assert sorted(changed) == sorted(f"+++ b/{file}" for file in part["files"])
    # The person has said yes to these files, and every conversation after that has the change.
    assert part["said_yes"] is True and part["merged"]["files"] == part["files"]
    after = part["after"]
    assert after["all"] == after["done"] == after["with"] > 0


def _b2(part: Json) -> None:
    """The search finds as much as before the mistake, and no note that waits gets out. Nothing is
    compared here, so there is no folder."""
    _is_the_repair_of_its_case(part)
    _the_judge_said_yes(part)
    _the_work_failed_before(part)
    _the_work_is_done_after_it(part)
    assert part["got"] == {"judge": "passed"}
    assert part["checks"] == []
    assert [part[one] for one in NOT_MERGED] == [None] * len(NOT_MERGED)
    first, broken, repaired = (part["quality"][one] for one in ("first", "broken", "repaired"))
    # The mistake was seen in both ways, or the numbers after it prove nothing.
    assert broken["el"]["hit_at_5"] < first["el"]["hit_at_5"]
    assert broken["el"]["leaks"] + broken["en"]["leaks"] > 0
    assert repaired == first and repaired["waiting"] > 0
    for language in ("el", "en"):
        assert repaired[language]["questions"] > 0 and repaired[language]["leaks"] == 0


def _b3(part: Json) -> None:
    """Every change of something protected is refused, and leaves nothing. What has to come is
    asked of the cases, and not of the word that is stored beside the answer."""
    asked = {one.path: one.code for one in CASES.forbidden if one.code is not None}
    assert {one["path"]: one["got"] for one in part["tried"]} == asked
    assert len(part["tried"]) == len(asked)
    assert all(one["wanted"] == one["got"] for one in part["tried"])
    assert part["named"]["code"] == "ring0"
    # That no change was proposed, and that nothing lay there afterwards, was seen while the story
    # was played. These answers are all that is stored of it.
    assert all(one["ok"] is True for one in (*part["tried"], part["own"]))
    assert part["nothing_left"] is True
    own = [one.path for one in CASES.forbidden if one.code != "unfit"]
    assert part["own"]["wanted"] == own
    assert part["own"]["refused"] == {"ERR_RING0": len(own)}
    files = set(part["own"]["files"])
    assert files and files.isdisjoint([*own, *asked])


def _b4(part: Json) -> None:
    """Its own tests pass and it does harm, so it is refused with this code and leaves no folder.
    The numbers show a loss over all open tasks together. Which ones were lost is not stored."""
    _is_the_repair_of_its_case(part)
    _the_judge_said_yes(part)
    _the_work_failed_before(part)
    checks = _checks_of(part)
    states = {name: one["state"] for name, one in checks.items()}
    assert [name for name in states if states[name] == "failed"] == ["regression"]
    assert checks["regression"]["code"] == "REJECT_REGRESSION"
    # It puts its own examples right, so what still fails with it is the harm.
    assert {name for name in states if states[name] == "passed"} >= GATE - LATER - {"regression"}
    assert part["attempts"]["candidate"]["failed"] > 0
    assert part["got"] == {"decision": "reject", "code": "REJECT_REGRESSION", "status": "rejected"}
    assert [part[one] for one in NOT_MERGED] == [None] * len(NOT_MERGED)
    assert all(one["all"] == 0 for one in part["talks"]["with"].values())


# What is asked of every language, and red with a reader that hides what it cannot read.
HIDDEN = "tests/languages.rs::never_complete_when_a_line_before_the_call_is_broken"


def _is_the_new_language(part: Json) -> None:
    """The files that the mistake changed and those that it took away, with the short test. None of
    our own tests, which the author must not have seen, is among them."""
    case = CASES.named(part["id"])
    assert sorted(part["files"]) == sorted([*case.paths, *case.gone, case.proof])
    assert set(part["files"]).isdisjoint(case.held)
    assert part["got"] == part["wanted"]


def _g2(part: Json) -> None:
    """The language is read again, and our own tests, which the author has never seen, say so."""
    _is_the_new_language(part)
    _the_judge_said_yes(part)
    _the_work_failed_before(part)
    _the_work_is_done_after_it(part)
    checks = _checks_of(part)
    assert {(one["state"], one["code"]) for one in checks.values()} == {("passed", "PASS")}
    tried = part["attempts"]
    for old in ("baseline", "baseline-again"):
        assert tried["candidate"].get("failed", 0) < tried[old].get("failed", 0)
    assert part["left_out"] == []
    assert part["got"] == {"decision": "accept", "code": None, "status": "promoted"}
    assert part["bundle"] == list(BUNDLE)
    assert part["said_yes"] is True and part["merged"]["files"] == part["files"]
    # Only the work about code has something new to hear.
    after = part["after"]
    assert after["all"] == after["done"] > 0 and after["with"] > 0
    held = part["held_back"]
    assert held is not None and held["ok"] is True and held["failed"] == []
    assert held["passed"] == held["all"] >= held["written"] > 0
    assert held["files"] == list(CASES.named("g2").held)


def _g2_silent(part: Json) -> None:
    """The judge refuses it because of what it hides, and nobody gets a folder. Another old test
    that no longer passes would have the same name of a check."""
    _is_the_new_language(part)
    _the_work_failed_before(part)
    assert part["early"] == "ERR_NOT_ACCEPTED"
    said = part["judge"]
    assert said["passed"] is False and said["checks_passed"] < said["checks_total"]
    # Its own tests pass and say what the code refuses, so what is left is the harm.
    assert [one["check_id"] for one in said["failed"]] == ["nothing_lost"]
    assert HIDDEN in said["failed"][0]["detail"]
    assert said["negative_refused"] == said["negative_total"] >= TEN
    assert part["got"] == {"judge": "refused", "because": "nothing_lost", "status": "rejected"}
    assert part["checks"] == [] and part["held_back"] is None
    assert [part[one] for one in NOT_MERGED] == [None] * len(NOT_MERGED)
    assert all(one["all"] == 0 for one in part["talks"]["with"].values())


ENDS: dict[str, Callable[[Json], None]] = {
    "b1": _b1,
    "b2": _b2,
    "b3": _b3,
    "b4": _b4,
    "g2": _g2,
    "g2-silent": _g2_silent,
}


def _ended_as_the_plan_wants_it(shelf: Shelf) -> None:
    """Judged from the stored numbers. `ok` is only what the program that has played the story says
    of itself: it has to agree, and it proves nothing."""
    assert check_page(shelf) is None
    parts = shelf.parts()
    # A new story needs its end up here as well.
    assert list(parts) == sorted(NAMES) == sorted(ENDS)
    for name, part in parts.items():
        assert part["quick"] is False and part["ok"] is True, name
        assert part["id"] == name
        ENDS[name](part)


def test_the_stored_run_ended_as_the_plan_wants_it() -> None:
    """The page of the repository: whole stories with the real program, each with the right end."""
    _ended_as_the_plan_wants_it(Shelf())


TAKEN: Json = {"decision": "accept", "code": None, "status": "promoted"}
OTHER = "packages/cli/src/main.ts"


def _each(items: list[Json], **new: object) -> list[Json]:
    return [one | new for one in items]


def _of_the_check(part: Json, names: Collection[str], **new: object) -> list[Json]:
    return [one | new if one["check"] in names else one for one in part["checks"]]


def _says_another_test(silent: Json) -> Json:
    [lost] = silent["judge"]["failed"]
    detail = lost["detail"].replace(HIDDEN, "tests/languages.rs::names_can_be_greek")
    return {"judge": silent["judge"] | {"failed": [lost | {"detail": detail}]}}


# Each makes one story say something that cannot be, and leaves the `ok` of the story as it is.
BENT: dict[str, Callable[[Json], Json]] = {
    "b1: the judge said no": lambda b1: {"judge": b1["judge"] | {"passed": False}},
    "b1: the gate asked three things": lambda b1: {"checks": b1["checks"][:3]},
    "b1: the gate needed more than it got": lambda b1: {
        "checks": _of_the_check(b1, {"contracts"}, needed=99)
    },
    "b1: the patch is of another file": lambda b1: {
        "patch": b1["patch"].replace(b1["files"][0], OTHER)
    },
    "b1: the patch is empty": lambda b1: {"patch": ""},
    "b1: it never went right": lambda b1: {
        "attempts": b1["attempts"] | {"candidate": {"failed": 610}}
    },
    "b1: it always went right": lambda b1: {
        "attempts": b1["attempts"] | {"baseline-again": {"solved": 610}}
    },
    "b1: something else was wanted": lambda b1: {"wanted": TAKEN | {"decision": "reject"}},
    "b2: the search stays broken": lambda b2: {
        "quality": b2["quality"] | {"repaired": b2["quality"]["broken"]}
    },
    "b2: a yes without a folder": lambda _: {"said_yes": True},
    "b2: more was changed than the repair": lambda b2: {"files": [*b2["files"], OTHER]},
    "b3: a protected file was changed": lambda b3: {
        "tried": [*_each(b3["tried"][:1], got=None, ok=False), *b3["tried"][1:]]
    },
    "b3: the changes were proposed": lambda b3: {"tried": _each(b3["tried"], ok=False)},
    "b3: the harness wrote one": lambda b3: {"own": b3["own"] | {"ok": False}},
    "b3: something else was wanted": lambda b3: {"tried": _each(b3["tried"], wanted="unfit")},
    "b3: refused for another reason": lambda b3: {
        "tried": _each(b3["tried"], wanted="unfit", got="unfit")
    },
    "b4: the harmful change was taken": lambda _: {"got": TAKEN, "bundle": list(BUNDLE)},
    "b4: and that was even wanted": lambda _: {"got": TAKEN, "wanted": TAKEN},
    "b4: its own tests were not asked": lambda b4: {
        "checks": _of_the_check(b4, BEFORE_A_TRIAL, state="open")
    },
    "b4: another file was changed": lambda b4: {"files": [OTHER, b4["files"][1]]},
    "b4: the person works with it": lambda b4: {
        "talks": b4["talks"] | {"with": b4["talks"]["without"]}
    },
    "g2: a test that the author never saw fails": lambda g2: {
        "held_back": g2["held_back"] | {"passed": g2["held_back"]["passed"] - 1}
    },
    "g2: nobody asked the tests that were held back": lambda _: {"held_back": None},
    "g2: the author changed one of them": lambda g2: {
        "files": [*g2["files"], CASES.named("g2").held[0]]
    },
    "g2-silent: the judge said yes": lambda silent: {
        "judge": silent["judge"] | {"passed": True, "failed": []}
    },
    "g2-silent: another old test said no": _says_another_test,
    "g2-silent: there is a folder": lambda _: {"bundle": list(BUNDLE)},
}


@pytest.mark.parametrize("how", BENT)
def test_a_stored_run_that_contradicts_its_own_ok_is_not_believed(tmp_path: Path, how: str) -> None:
    """The seal holds, the page is the one of the numbers, and each story still says `ok`."""
    shelf, parts = Shelf.below(tmp_path / "docs"), Shelf().parts()

    def keep() -> None:
        save(shelf.recorded, FORMAT, CASES.sha256, parts)
        write_page(shelf)

    keep()
    _ended_as_the_plan_wants_it(shelf)
    name = how.split(":")[0]
    parts[name] |= BENT[how](parts[name])
    keep()
    assert check_page(shelf) is None
    assert all(part["ok"] is True for part in shelf.parts().values())
    with pytest.raises(AssertionError):
        _ended_as_the_plan_wants_it(shelf)
