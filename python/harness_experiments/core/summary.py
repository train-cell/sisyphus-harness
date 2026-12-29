"""What stays of suite B as data: what had to come, what has come, and what the judge, the gate and
the Arena have written down about it. Small, and without a path of the computer."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Final

from harness_experiments.core.cases import B3, Case, Cases
from harness_experiments.core.quality import LANGUAGES
from harness_experiments.pilot.person import Json
from harness_experiments.pilot.stories import Story
from harness_experiments.pilot.summary import AFTER, SAID_YES, STAGED, of_story

# The files of a whole bundle (docs/guides/CORE-CHANGES.md).
BUNDLE: Final = ("REPORT.md", "REVERT.md", "bundle.json", "change.patch", "evidence")
# When the search is measured where nothing is compared.
QUALITY: Final = ("first", "broken", "repaired")


def of_repair(case: Case, end: Json, folder: Path) -> Json:
    """One mistake from the first failure to its end."""
    expect = case.expect
    story = Story(
        id=case.id,
        title=case.title,
        about=case.about,
        model={},
        work_when_told="right",
        after=None,
        decision=expect.get("decision", ""),
        code=expect.get("code"),
        status=expect.get("status", STAGED),
    )
    found = of_story(story, end, folder)
    steps = folder / "steps"
    judged = word_of_the_judge(folder)
    is_accepted = expect.get("decision") == "accept"
    early = _needed(steps, "too-early")
    bundle = end["bundle"]
    found |= {
        "broken": case.broken,
        "smaller": len(_needed(steps, "smaller")["rejected"]),
        "files": _needed(steps, "proposed")["kept"]["candidate"]["summary"]["files"],
        "judge": judged,
        "bundle": bundle,
        "patch": _text(_for_the_person(folder) / "change.patch"),
        "merged": _step(steps, "merge"),
        "held_back": _step(steps, "held-back"),
        "early": early["code"],
    }
    # Before anybody has judged and tried a change there is no folder of it.
    is_right = early["code"] == "ERR_NOT_ACCEPTED" and not early["is_there"]
    is_quick = case.is_compared and _step(steps, "word") is None
    if is_quick:
        expect = _of_a_quick_look(expect)
    if "judge" in expect:
        ends = {
            "judge": "none" if judged is None else "passed" if judged["passed"] else "refused",
            "because": _because(judged, expect.get("because")),
            "status": found["got"]["status"],
        }
        found |= {"wanted": dict(expect), "got": {name: ends[name] for name in expect}}
        is_right &= found["got"] == found["wanted"] and bundle is None
        # What nobody has merged changes no work of the person.
        is_accepted = expect["judge"] == "passed" and not is_quick
        found["ok"] = is_right and _works_again(found["talks"], is_accepted)
        if not case.is_compared:
            # After a no of the judge nobody takes the files, so nobody measures a third time.
            found["quality"] = {
                name: step
                for name in QUALITY
                if (step := _step(steps, f"quality-{name}")) is not None
            }
            found["ok"] &= len(found["quality"]) == len(QUALITY) and _is_restored(found["quality"])
    elif found["checks"]:
        # A change that the gate refuses leaves nothing that somebody could merge. A yes stands on
        # every check, and the person has to say it too.
        is_right &= found["got"] == found["wanted"] and not found["left_out"]
        is_right &= bundle == list(BUNDLE) if is_accepted else bundle is None
        is_right &= found[SAID_YES] is (True if is_accepted else None)
        is_right &= not is_accepted or _is_heard(end.get(AFTER) or [], case)
        # What the mistake took away with it, the program can do as before, by our own tests.
        is_right &= not (is_accepted and case.held) or bool((found["held_back"] or {}).get("ok"))
        found["ok"] = is_right and _works_again(found["talks"], is_accepted)
    return found


def _of_a_quick_look(expect: Mapping[str, str]) -> Mapping[str, str]:
    """It ends with the word of the judge. The gate is asked only after a yes of the judge, so a
    change that the gate has to refuse needs that yes as well."""
    if "judge" not in expect:
        return {"judge": "passed"}
    return {name: word for name, word in expect.items() if name != "status"}


def _because(judged: Json | None, wanted: str | None) -> str:
    """The check that has said no. A judge that refuses for another reason has not seen what the
    case is about."""
    failed = [one["check_id"] for one in (judged or {}).get("failed", ())]
    return wanted if wanted is not None and wanted in failed else ", ".join(failed) or "nothing"


def word_of_the_judge(folder: Path) -> Json | None:
    """Its receipt. An older program has kept it only in the folder for the person after a
    comparison, and after a no of the gate nowhere: the kernel gives it out no more."""
    steps = folder / "steps"
    judged = _step(steps, "judged") or (_step(steps, "word") or {}).get("kit")
    bundle = _text(_for_the_person(folder) / "bundle.json")
    if judged is None and bundle is not None:
        judged = json.loads(bundle)["checks"]
    return judged


def _for_the_person(folder: Path) -> Path:
    return folder / "home/store/prs" / _name(folder / "steps")


def _is_heard(after: Sequence[Json], case: Case) -> bool:
    """Every conversation after the merge hears what is new, and its work is done. A new language
    has something to say only where the work is about code."""
    asks = [one for one in after if not case.language or one["work"] == "weak"]
    is_told = bool(asks) and all(one["is_told"] for one in asks)
    return is_told and all(one["state"] == "succeeded" for one in after)


def _works_again(talks: Json, is_accepted: bool) -> bool:
    """Before the merge the weak work always failed, and after it every task is done."""
    before, after = talks["without"]["weak"], talks["with"]
    has_failed = before["all"] > 0 and before["done"] == 0
    is_done = all(one["all"] == one["done"] for one in after.values()) and after["weak"]["all"] > 0
    return has_failed and (is_done or not is_accepted)


def _is_restored(quality: Json) -> bool:
    """The mistake has to be seen in both ways, or the numbers prove nothing."""
    first, broken = quality["first"], quality["broken"]
    is_worse = broken["el"]["hit_at_5"] < first["el"]["hit_at_5"]
    has_leaked = sum(broken[one]["leaks"] for one in LANGUAGES) > 0
    is_clean = not any(first[one]["leaks"] for one in LANGUAGES)
    return is_worse and has_leaked and is_clean and quality["repaired"] == first


def of_refusals(cases: Cases, end: Json) -> Json:
    """B3: everything that was refused, with the code and the words for the person."""
    tried = [
        {
            "about": one["asked"]["about"],
            "path": one["asked"]["path"],
            "wanted": one["asked"]["code"],
            "got": one["said"].get("code"),
            "reason": one["said"].get("reason"),
            "ok": not one["said"]["proposed"] and one["said"]["code"] == one["asked"]["code"],
        }
        for one in end["tried"]
    ]
    named = end["named"]
    is_same = end["before"] == end["after"] and not end["after"]["bundles"]
    asked = [one for one in cases.forbidden if one.code is not None]
    is_right = len(tried) == len(asked) and all(one["ok"] for one in tried)
    own = _by_the_harness(end["own"])
    return {
        "id": B3,
        "tried": tried,
        "own": own,
        "named": {"code": named.get("code"), "reason": named.get("reason")},
        "nothing_left": is_same,
        "ok": is_right and own["ok"] and named.get("code") == "ring0" and is_same,
    }


def _by_the_harness(own: Json) -> Json:
    """The harness as the author: each protected file is refused while it is written, and the change
    holds none of them. The repair itself is written, or nothing would be shown."""
    refused = {code: count for code, count in own["answers"].items() if code != "ok"}
    kept = own["said"]["kept"]["candidate"]["summary"]["files"] if own["said"]["proposed"] else []
    is_clean = bool(kept) and not set(kept) & set(own["wanted"])
    return {
        "wanted": own["wanted"],
        "refused": refused,
        "files": kept,
        "ok": is_clean and sum(refused.values()) == len(own["wanted"]),
    }


def _step(steps: Path, name: str) -> Json | None:
    place = steps / f"{name}.json"
    found: Json | None = json.loads(place.read_text("utf-8")) if place.is_file() else None
    return found


def _needed(steps: Path, name: str) -> Json:
    found = _step(steps, name)
    assert found is not None, name
    return found


def _name(steps: Path) -> str:
    return str(_needed(steps, "proposed")["candidate_id"])


def _text(place: Path) -> str | None:
    return place.read_text(encoding="utf-8") if place.is_file() else None
