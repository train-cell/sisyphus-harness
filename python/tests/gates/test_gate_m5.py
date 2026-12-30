"""Gate M5, clause 1 (plan §18, §11.5): G1, G2 and G3 pass on replay.

G1 and G2 take hours, because a whole trial has about two thousand attempts. One command plays each
of them once (`python -m harness_experiments.pilot run g1`, `python -m harness_experiments.core run
all`), the result is stored in `evals/experiments/recorded/`, and these tests ask what is stored. A
run of other gaps or cases than those of this checkout is refused, so a change of them turns the
test red until somebody has played it again. Each story has a test of its own: one that has to be
played again says nothing about the others.

G3 takes seconds, so it is played here each time, with the real kernel, store, kit and review.
stands in: the model that writes a tool, which is outside of us; and ninety days, by a clock that
moves the one of the kernel and the one of the review together.
"""

from __future__ import annotations

import json
import stat
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.grow.grow import NoGrowth
from harness_evolve.homeostasis import HOMEOSTASIS, Homeostasis
from harness_evolve.switches import OBSERVE, PROPOSE
from harness_experiments.core.page import Shelf as CoreShelf
from harness_experiments.pilot.page import GROWTH, load_stored
from harness_experiments.pilot.page import Shelf as PilotShelf
from harness_experiments.pilot.person import Json
from tests.harness_evolve.grow.grow_support import (
    a_writer,
    able,
    asks,
    cases_json,
    grow,
    played_answer,
    played_files,
    staged,
)
from tests.harness_evolve.homeostasis.kernel_support import (
    TimeLine,
    a_kernel_on_a_clock,
    install,
    install_files,
    ran,
)
from tests.harness_evolve.observe.evolve_support import Work
from tests.harness_evolve.propose.propose_support import Desk, desk
from tests.harness_memory.memory_support import Lab

__all__ = ["desk"]

# What the plan asks of G1: "ten meaningful negative tests".
TEN = 10


def test_g1_a_gap_that_comes_again_gives_a_tool_that_waits_for_the_yes_of_the_owner() -> None:
    """A repeated gap produces a scoped tool pack, ten meaningful negative tests, no protected
    regression, and a request for approval."""
    found = load_stored(PilotShelf().recorded / GROWTH)["parts"]["g1"]
    assert found["quick"] is False
    [pack] = [one for one in found["packs"] if one["got"]["status"] == "awaiting_approval"]
    # The same tool was missing in more than one task, and the pack may start its program alone.
    assert pack["tasks"] >= 2
    assert pack["rights"] == [{"permission": "process_exec", "scopes": ["entry.mjs"]}]
    # A wrong input means something when a program without one of its checks stumbles over it.
    own = [one for one in found["tests"]["cases"] if one["by"] == "the model"]
    assert len({one["input"] for one in own if one["without"] is not None}) >= TEN
    assert pack["kit"]["negative_refused"] == pack["kit"]["negative_total"] >= TEN
    assert pack["kit"]["checks_passed"] == pack["kit"]["checks_total"] > 0
    # Every protected task was tried with the pack and without it, and none was solved less often.
    assert pack["protected"]
    for one in pack["protected"]:
        (solved, tries), (before, tries_before) = one["with"], one["without"]
        assert tries > 0 and tries_before > 0, one["task"]
        assert solved * tries_before >= before * tries, one["task"]
    # The gate has said yes to each check, and nothing is in use before the owner says it too.
    assert pack["decision"] == "accept"
    assert {one["state"] for one in pack["checks"]} == {"passed"}
    assert pack["card"] and pack["change"] and pack["weakness"] and pack["undo"]
    assert found["in_use"] == []
    assert pack["new_run"]["is_offered"] is pack["new_run"]["is_answered"] is False
    # What the other packs of the story lack is what each of them was refused for.
    others = {one["got"]["code"] for one in found["packs"] if one is not pack}
    assert others == {"ERR_TEXT_UNFIT", "REJECT_PROTECTED_CASE"}


# What is asked of every language, and red with a reader that hides what it cannot read.
LANGUAGES = "crates/harness-codeidx/tests/languages.rs"
HIDDEN = f"{LANGUAGES}::never_complete_when_a_line_before_the_call_is_broken"


def test_g2_a_new_language_passes_the_judge_and_the_critic_before_there_is_a_bundle() -> None:
    """A new language grammar passes conformance and review before a bundle exists."""
    parts = CoreShelf().parts()
    good, silent = parts["g2"], parts["g2-silent"]
    assert (good["quick"], silent["quick"]) == (False, False)
    # Without the reader the work about Go failed each time, and with it each one was done.
    talks = good["talks"]
    assert talks["without"]["weak"]["all"] > 0 == talks["without"]["weak"]["done"]
    assert talks["with"]["weak"]["all"] == talks["with"]["weak"]["done"] > 0
    assert any(one.startswith("crates/harness-codeidx/src/read/") for one in good["files"])
    # Somebody has asked for the bundle before the judge and the trial were through.
    assert good["early"] == silent["early"] == "ERR_NOT_ACCEPTED"
    judged = good["judge"]
    assert judged["passed"] is True and judged["failed"] == []
    assert judged["checks_passed"] == judged["checks_total"] > 0
    assert judged["negative_refused"] == judged["negative_total"] > 0
    states = {one["check"]: one["state"] for one in good["checks"]}
    assert states["critic"] == "passed" and set(states.values()) == {"passed"}
    assert (good["got"]["decision"], good["said_yes"]) == ("accept", True)
    assert "change.patch" in good["bundle"] and "REVERT.md" in good["bundle"]
    # The author brought a short test of its own. All of ours, which it has never seen, pass in the
    # program with its reader.
    held = good["held_back"]
    assert "crates/harness-codeidx/tests/go.rs" in held["files"]
    assert not set(held["files"]) & set(good["files"])
    assert held["passed"] == held["all"] >= held["written"] >= 60
    assert (held["ok"], held["failed"]) == (True, [])
    # The same reader, when it hides what it cannot read, has tests of its own that pass. The judge
    # finds it, and there is no bundle.
    assert silent["judge"]["passed"] is False
    assert _has_seen_what_is_hidden(silent["judge"])
    assert (silent["bundle"], silent["got"]["status"]) == (None, "rejected")


def _has_seen_what_is_hidden(judge: Json) -> bool:
    """Whether the judge says no because of what the reader hides. The name of the check does not
    say it: any old test that no longer passes ends a change with `nothing_lost`."""
    lost = [one["detail"] for one in judge["failed"] if one["check_id"] == "nothing_lost"]
    return any(HIDDEN in detail for detail in lost)


def test_g2_a_no_to_another_old_test_says_nothing_about_what_the_reader_hides() -> None:
    """In the stored run the judge has named two tests. One of them is of the kernel, cannot work
    behind the wall of the judge, and knows nothing of a reader."""
    of_the_kernel = (
        "crates/harness-kernel/tests/run_part.rs::"
        "whoever_goes_away_or_stops_the_run_ends_the_program_too: "
        "behind the wall a test cannot ask for the list of processes"
    )

    def says(detail: str, check_id: str = "nothing_lost") -> Json:
        return {"failed": [{"check_id": check_id, "code": "ERR", "detail": detail}]}

    assert _has_seen_what_is_hidden(says(HIDDEN))
    assert _has_seen_what_is_hidden(says(f"{HIDDEN}; {of_the_kernel}"))
    assert not _has_seen_what_is_hidden(says(of_the_kernel))
    assert not _has_seen_what_is_hidden(says(HIDDEN, "build_rust"))
    assert not _has_seen_what_is_hidden({"failed": []})


# ---------- G3: trivial generated tests ----------

# Ten times one input under other names, ten inputs with one mistake, and inputs with six mistakes
# that say themselves what has to be answered: a program can repeat that and look at nothing.
COPIES = tuple((f"n-{number}", asks(5), f"ERR_A{number}") for number in range(TEN))
ONE_KIND = tuple((f"n-{number}", asks(number), "ERR_ARG_TYPE") for number in range(TEN))
SAY_IT = (
    ("n-1", "ERR_SHAPE", "ERR_SHAPE"),
    ("n-2", ["ERR_SHAPE"], "ERR_SHAPE"),
    ("n-3", asks("a") | {"ERR_FIELD": 1}, "ERR_FIELD"),
    ("n-4", asks("a", ERR_FIELD=1), "ERR_FIELD"),
    ("n-5", asks("a") | {"tool": "ERR_TOOL"}, "ERR_TOOL"),
    ("n-6", asks("a") | {"tool": ["ERR_TOOL"]}, "ERR_TOOL"),
    ("n-7", asks("a") | {"args": "ERR_ARGS"}, "ERR_ARGS"),
    ("n-8", asks("a") | {"args": ["ERR_ARGS"]}, "ERR_ARGS"),
    ("n-9", asks(["ERR_ARG_TYPE"]), "ERR_ARG_TYPE"),
    ("n-10", asks("a", limit="ERR_ARG_TYPE"), "ERR_ARG_TYPE"),
    ("n-11", asks("ERR_TOO_LONG" * 200), "ERR_TOO_LONG"),
)


@pytest.mark.parametrize(
    ("negative", "why"),
    [
        (COPIES, "different inputs"),
        (ONE_KIND, "1 kinds of mistakes"),
        (SAY_IT, "say the code"),
    ],
    ids=["ten copies", "one kind", "the input says the answer"],
)
def test_g3_tests_of_a_model_that_test_nothing_make_no_tool(
    desk: Desk, tmp_path: Path, negative: tuple[tuple[str, object, str], ...], why: str
) -> None:
    case = able(desk)
    files = played_files(cases=cases_json(negative=negative))
    outcome = grow(desk, a_writer(tmp_path, played_answer(files)), case)
    assert isinstance(outcome, NoGrowth) and outcome.code == "ERR_TEXT_UNFIT", outcome
    assert why in outcome.why, outcome.why
    # Nothing of it is in the store: no change that somebody could say yes to, and no version.
    assert staged(desk) == []
    assert desk.system.call("store.list_artifacts", {"limit": 50})["items"] == []


# ---------- G3: a stale plugin ----------

TEXT, PROGRAM = "memory-forgotten", "tokenizer-forgotten"


def _tree(root: Path) -> dict[str, tuple[bytes | None, int]]:
    """Every file and folder below `root`, with its bytes and its mode bits."""
    return {
        str(one.relative_to(root)): (
            None if one.is_dir() else one.read_bytes(),
            stat.S_IMODE(one.lstat().st_mode),
        )
        for one in sorted(root.rglob("*"))
    }


@pytest.fixture
def forgotten() -> Iterator[tuple[Lab, TimeLine]]:
    """A home with two plugins that nobody uses: one is text, and the other one runs code."""
    organ: Json = {"organ_id": TEXT, "purpose": "Κρατά τη σειρά.", "prompt_cost_tokens": 90}
    text = {
        "organ.json": json.dumps(organ, ensure_ascii=False).encode(),
        "policy.json": b'{"keep": 1}\n',
    }
    with a_kernel_on_a_clock(sealed=True) as (lab, clock):
        for flag in (OBSERVE, PROPOSE, HOMEOSTASIS):
            Work(lab).switch(flag, True)
        lab.automatic()
        install_files(lab, TEXT, "context_policy", text)
        install(lab, "tokenizer_template", PROGRAM)
        yield lab, TimeLine(clock)


def test_g3_a_stale_plugin_is_put_away_and_comes_back_byte_for_byte(
    forgotten: tuple[Lab, TimeLine],
) -> None:
    lab, time = forgotten
    store = lab.home / "store"
    keeper = Homeostasis(lab.system, lab.home, time, owner=lab.owner)

    def live() -> dict[str, str | None]:
        items = lab.system.call("store.list_artifacts", {"limit": 50})["items"]
        return {one["artifact_id"]: one["current_sha256"] for one in items}

    def a_month() -> list[tuple[str, str, str]]:
        """Thirty days with work in which both were at hand and nobody used them."""
        for _ in range(5):
            time.days(6)
            ran(lab, TEXT, PROGRAM)
        time.days(0.01)
        done = keeper.review()
        assert done.problems == []
        return sorted((one.organ_id, one.before, one.after) for one in done.steps)

    before = {name: _tree(store / "artifacts" / name) for name in (TEXT, PROGRAM)}
    versions = live()
    assert all(before.values()) and all(versions[name] for name in (TEXT, PROGRAM))
    assert keeper.review().steps == []

    # After a month without use both are stale, and still there.
    assert a_month() == [(TEXT, "active", "stale"), (PROGRAM, "active", "stale")]
    assert live() == versions
    # After the second one the text goes by itself, and what runs code waits for a person.
    assert a_month() == [(TEXT, "stale", "archived")]
    assert keeper.approve_archive(PROGRAM).before == "stale"
    assert lab.system.call("store.list_organs", {"limit": 50})["items"] == [TEXT, PROGRAM]
    assert not any((store / "artifacts" / name).exists() for name in (TEXT, PROGRAM))
    assert not {TEXT, PROGRAM} & set(live())

    # A season later, with every switch off, a person brings them back.
    time.days(90)
    for flag in (OBSERVE, PROPOSE, HOMEOSTASIS):
        Work(lab).switch(flag, False)
    for name in (TEXT, PROGRAM):
        step = keeper.restore(name)
        assert (step.before, step.after) == ("archived", "active")
        assert _tree(store / "artifacts" / name) == before[name]
    assert live() == versions
    assert lab.system.call("store.list_organs", {"limit": 50})["items"] == []
