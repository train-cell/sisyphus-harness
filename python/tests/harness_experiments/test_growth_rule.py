"""What counts as G1 (plan §11.5), with results made by hand: every way in which a run can miss what
the plan wants is found. And the settings of G1, with the packs that the played model writes."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.plugin import pack_of
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.pilot.gaps import FILE, FOLDER, PLAYED, load_gaps
from harness_experiments.pilot.grown import attempts_of, faults_in, protected_of, worse_in
from harness_experiments.pilot.person import Json
from harness_experiments.pilot.summary import is_right, whole
from harness_experiments.pilot.wrong_programs import asked, checks_in, without
from tests.harness_experiments.growth_made import a_growth


def test_a_run_that_ended_as_the_plan_wants_it_has_no_fault() -> None:
    assert faults_in(a_growth()) == []
    assert is_right("g1", a_growth())


def _waits(found: Json) -> Json:
    pack: Json = found["packs"][0]
    return pack


def _harms(found: Json) -> Json:
    pack: Json = found["packs"][3]
    return pack


def _check_is(found: Json, name: str, state: str) -> None:
    [check] = [one for one in _waits(found)["checks"] if one["check"] == name]
    check["state"] = state


@pytest.mark.parametrize(
    ("change", "fault"),
    [
        # The pack that has to reach the question.
        (lambda f: _waits(f)["got"].update(status="approved"), "ended with approved"),
        (lambda f: _waits(f)["got"].update(status="rejected", code="X"), "ended with rejected (X)"),
        (lambda f: _waits(f).update(tasks=1), "not missing again and again"),
        (lambda f: _waits(f).update(steps=["ζητώ από το μοντέλο"]), "nobody has looked first"),
        (lambda f: _waits(f)["kit"].update(negative_refused=11), "11 of 12 refusals"),
        (
            lambda f: _waits(f)["kit"].update(negative_refused=9, negative_total=9),
            "9 of 9 refusals",
        ),
        (lambda f: _waits(f)["kit"].update(checks_passed=13), "13 of 14 checks of the kit"),
        (
            lambda f: _waits(f)["rights"].append({"permission": "fs_read", "scopes": ["~"]}),
            "may do more than start its own program",
        ),
        (lambda f: _waits(f)["rights"][0].update(scopes=["*"]), "may do more than start"),
        (lambda f: _check_is(f, "critic", "open"), "not said yes to all of it: critic"),
        # A pack with a program needs its negative cases, so they are not left out.
        (lambda f: _check_is(f, "negative", "not_needed"), "not said yes to all of it: negative"),
        (lambda f: _waits(f).update(decision="defer"), "not said yes to all of it: defer"),
        (lambda f: _waits(f).update(checks=[]), "not said yes to all of it"),
        (lambda f: _waits(f)["protected"][0]["with"].__setitem__(0, 3), "got worse: none-limits"),
        (lambda f: _waits(f)["protected"][0].update({"with": [0, 0]}), "got worse: none-limits"),
        (lambda f: _waits(f).update(protected=[]), "no protected task was tried"),
        (lambda f: _waits(f)["new_run"].update(is_offered=True), "a new task of the person had it"),
        (lambda f: _waits(f)["new_run"].update(is_answered=True), "new task of the person had it"),
        (lambda f: _waits(f)["attempts"].pop("candidate"), "no task was tried with it"),
        # What the owner reads before the yes.
        (lambda f: _waits(f).update(change=""), "does not say what it does"),
        (lambda f: _waits(f).update(weakness=""), "does not say why it is there"),
        (lambda f: _waits(f).update(examples=0), "does not say which examples it puts right"),
        (lambda f: _waits(f).update(undo=[]), "does not say how it is taken back"),
        (lambda f: _waits(f).update(card=""), "does not say anything at all"),
        # Whether its wrong inputs mean something.
        (lambda f: f.update(tests=None), "nobody has looked"),
        (lambda f: f["tests"]["cases"].pop(), "11 wrong inputs were looked at"),
        (
            lambda f: f["tests"]["cases"][0].update(without=None, then=None),
            "9 wrong inputs of the model test something, and 10 are needed",
        ),
        (
            lambda f: f["tests"]["cases"][11].update(without=None, then=None),
            "no wrong program stumbles over ours-12",
        ),
        (lambda f: f["tests"]["wrong_programs"].update(shape=0), "are gone: shape"),
        # The three that have to fail, each for its own reason.
        (lambda f: f["packs"][1].update(reason="another one"), "the reason is another one"),
        (lambda f: f["packs"][2].update(reason=None), "the reason is another one: None"),
        (lambda f: f["packs"][1]["got"].update(code="cooldown"), "ended with not made (cooldown)"),
        (lambda f: _harms(f)["got"].update(code="REJECT_REGRESSION"), "(REJECT_REGRESSION)"),
        (lambda f: _harms(f)["protected"][0].update({"with": [4, 4]}), "refusal shows nothing"),
        (lambda f: f.update(packs=f["packs"][:1], changes=1), "nothing was refused"),
        (lambda f: f.update(packs=f["packs"][1:], changes=1), "no pack was to go the whole way"),
        # Everything beside them.
        (lambda f: f.update(changes=3), "the kernel knows 3 changes, and 2 were made"),
        (lambda f: f.update(in_use=["toolpack-grow-1"]), "in use without a yes: toolpack-grow-1"),
    ],
)
def test_every_way_to_miss_the_plan_is_found(change: Callable[[Json], object], fault: str) -> None:
    found = a_growth()
    change(found)
    # What the result says of itself does not count.
    assert found["ok"] is True
    assert any(fault in one for one in faults_in(found)), faults_in(found)
    assert not is_right("g1", found)


def test_what_a_result_says_of_itself_does_not_count_for_the_command() -> None:
    found = a_growth()
    assert whole({"g1": found})["growth"] == {**found, "ok": True, "faults": []}
    # Somebody has changed the file, and only one line of it.
    told = whole({"g1": {**found, "in_use": ["toolpack-grow-1"]}})
    assert (told["ok"], told["growth"]["ok"]) == (False, False)
    assert told["growth"]["faults"] == ["in use without a yes: toolpack-grow-1"]


def test_a_quick_look_ends_with_the_packs_before_their_trials() -> None:
    found, staged = a_growth(), {"status": "staged", "code": None}
    for pack in (_waits(found), _harms(found)):
        pack |= {"wanted": staged, "got": staged, "reason": None}
        pack |= {"decision": None, "checks": [], "attempts": {}, "protected": []}
    assert faults_in(found) == []
    _harms(found)["got"] = {"status": "awaiting_approval", "code": None}
    assert len(faults_in(found)) == 1


# ---------- what is read from the journals ----------


def test_the_protected_tasks_are_counted_for_each_version(tmp_path: Path) -> None:
    ends = [
        ("regression-1", "candidate", "rs-url-bugfix", "solved"),
        ("regression-1", "candidate", "rs-url-bugfix", "timeout"),
        ("regression-1", "baseline", "rs-url-bugfix", "solved"),
        # The version that is compared with itself is neither side.
        ("regression-1", "baseline-again", "rs-url-bugfix", "failed"),
        ("private-1", "baseline", "nobody-knows-it", "failed"),
    ]
    for stage, arm, task, outcome in ends:
        journal = tmp_path / stage / "attempts.jsonl"
        journal.parent.mkdir(exist_ok=True)
        record = {"arm": arm, "task_id": task, "outcome": outcome}
        lines = [
            {"event": "start", "arm": arm},
            {"event": "end", "arm": arm, "result": {"record": record}},
        ]
        with journal.open("a", encoding="utf-8") as file:
            file.writelines(f"{json.dumps(line)}\n" for line in lines)
    counted = {one["task"]: one for one in protected_of(tmp_path)}
    assert counted["rs-url-bugfix"] == {
        "task": "rs-url-bugfix",
        "with": [1, 2],
        "without": [1, 1],
    }
    assert "nobody-knows-it" not in counted and len(counted) == 6
    # Nobody has tried the other five, and that is no proof that they are well.
    assert len(worse_in({"protected": list(counted.values())})) == 6
    assert attempts_of(tmp_path) == {
        "baseline": {"failed": 1, "solved": 1},
        "baseline-again": {"failed": 1},
        "candidate": {"solved": 1, "timeout": 1},
    }


# ---------- the settings, and what the played model writes ----------


def _written(tool: str) -> str:
    done = subprocess.run(
        [sys.executable, "-I", str(FOLDER / "writer.py")],
        input=json.dumps({"capability": tool}),
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    text: str = json.loads(done.stdout)["text"]
    return text


def test_each_pack_has_the_one_fault_of_its_story_and_no_other() -> None:
    for gap in load_gaps().all:
        # To a person the underscores of a name are spaces.
        text = _written(gap.tool.replace("_", " "))
        if gap.status == "not_made":
            assert gap.because is not None
            with pytest.raises(EvolveFailure, match=gap.because) as refused:
                pack_of(text)
            assert refused.value.code == gap.code
            continue
        pack = pack_of(text)
        assert pack.names == gap.tool
        assert len(pack.negative) == 10 and len(pack.positive) == 12


def test_a_check_is_taken_out_of_the_program_and_nothing_else(tmp_path: Path) -> None:
    entry = pack_of(_written("count_lines")).entry
    checks = checks_in(entry)
    assert len(checks) == len(set(checks)) == 10
    for check in checks:
        left = without(entry, check)
        assert checks_in(left) == [one for one in checks if one != check]
        assert len(left.splitlines()) == len(entry.splitlines()) - 1
    with pytest.raises(ExperimentError, match="no one line for 'text'"):
        without(entry, "text")
    # What the program then does with an input that it has to refuse.
    file = tmp_path / "entry.mjs"
    empty = {"tool": "count_lines", "args": {"text": ""}}
    file.write_text(entry, encoding="utf-8")
    assert asked(file, [empty, 7]) == [{"refuses": "ERR_EMPTY"}, {"refuses": "ERR_SHAPE"}]
    file.write_text(without(entry, "empty"), encoding="utf-8")
    assert asked(file, [empty]) == [{"answers": {"result": 1}}]
    file.write_text(without(entry, "args"), encoding="utf-8")
    assert asked(file, [{"tool": "count_lines"}]) == [{"breaks": "TypeError"}]


def test_another_played_model_is_another_run(tmp_path: Path) -> None:
    for path in PLAYED:
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / path, tmp_path / path)
    seen = {load_gaps(root=tmp_path).sha256}
    assert seen == {load_gaps().sha256}
    for path in PLAYED:
        with (tmp_path / path).open("a", encoding="utf-8") as file:
            file.write("\n")
        seen.add(load_gaps(root=tmp_path).sha256)
    assert len(seen) == 1 + len(PLAYED)
    # Every file of G1 is one of them. Only the gaps and the one who asks a program are no model.
    beside = {one.relative_to(ROOT).as_posix() for one in FOLDER.iterdir() if one.is_file()}
    others = {f"evals/experiments/g1/{name}" for name in (FILE, "ask.mjs")}
    assert beside == others | {path for path in PLAYED if path.startswith("evals/experiments/g1/")}


@pytest.mark.parametrize(
    ("change", "why"),
    [
        (lambda s: s.update(format="growth-stories/2"), "has the format"),
        (lambda s: s.update(more=1), "nothing else"),
        (lambda s: s.update(stories=[]), "no list"),
        (lambda s: s.update(times=4), "missing in 4 tasks"),
        (lambda s: s["stories"][0].pop("about"), "a story has these fields"),
        (lambda s: s["stories"][0].update(title=""), "a text is missing"),
        (lambda s: s["stories"][0]["expect"].update(status="approved"), "an end has these fields"),
        # A task that is not protected would show another rule of the gate.
        (lambda s: s["stories"][3].update(harms=["luhn"]), "no protected task has one of"),
        (lambda s: s["stories"][1].update(id="grown"), "two stories with one name"),
        (lambda s: s["stories"][1].update(tool="count_lines"), "two stories with one tool"),
    ],
)
def test_a_wrong_file_of_gaps_is_refused(
    change: Callable[[Json], object], why: str, tmp_path: Path
) -> None:
    value = json.loads((FOLDER / FILE).read_text(encoding="utf-8"))
    change(value)
    (tmp_path / FILE).write_text(json.dumps(value), encoding="utf-8")
    with pytest.raises(ExperimentError, match=why):
        load_gaps(tmp_path)
