"""One experiment from its registration to its verdict (plan §11.4, §11.6), with the real Arena, the
real arm and the real program. Only the model is played."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, kernel_binary, short_base
from harness_experiments.registration import FILE, HOME, covered
from harness_experiments.report import render
from harness_experiments.result import MAIN, RESULT_FILE, AttemptNumbers, Result, load
from harness_experiments.run import Bench, run_experiment
from harness_experiments.settings import load_experiment
from harness_experiments.summary import plain
from harness_protocol.canonical import canonical_json
from tests.harness_experiments.lab import Lab, answer, at_work, calls, says

# What `code_search` says about a name that the project does not have.
NOTHING_FOUND = "no symbol in a file that the index reads has this name"


def _run(lab: Lab, out: Path, *, quick: bool = True) -> tuple[Result, list[str]]:
    told: list[str] = []
    done = run_experiment(load_experiment(lab.root, "e1"), Bench(out, told.append, quick))
    return done, told


def _without_times(result: Result) -> list[AttemptNumbers]:
    """Everything that has to be the same again. How long something takes is not."""
    return [replace(item, program_ms=0, around_ms=0) for item in result.attempts]


def test_a_run_goes_from_the_registration_to_a_verdict_and_again_gives_the_same_numbers(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    done, told = _run(lab, tmp_path / "one" / "e1")
    # The registration stands before the first attempt, and the baseline runs alone first.
    assert "registered as" in told[0]
    assert "the earlier run" in told[1]
    assert done.registered_utc <= done.runs[0].started_utc <= done.runs[1].started_utc
    assert [item.outcome for item in done.attempts] == ["solved"] * 4
    assert {item.arm for item in done.of("baseline", "earlier")} == {"baseline"}
    assert {item.arm for item in done.attempts if item.part == MAIN} == {
        "baseline",
        "baseline-again",
        "aided",
    }
    for item in done.attempts:
        assert (item.turns, item.calls, item.repeated, item.helpers) == (2, 1, 0, 0)
        assert item.program_ms is not None and item.program_ms > 0
        assert item.around_ms is not None and item.around_ms > 0
        assert item.usd is not None and item.usd > 0
        assert item.specials == {"false_blocks": 0.0, "needless_calls": 0.0}
    word, reasons = done.verdict("aided")
    assert word == "undecided"
    assert any("pairs" in reason for reason in reasons)
    shown = plain(done)
    assert (shown["status"], shown["is_quick"]) == ("tested-isolated", True)
    assert str(tmp_path) not in canonical_json(shown)

    # What was written down gives the same result back.
    stored = load(tmp_path / "one" / "e1" / RESULT_FILE)
    assert stored.to_json() == done.to_json()
    # A reader finds the arms in the order of the settings: first what is compared with.
    for found in (done, stored):
        assert [arm["arm"] for arm in plain(found)["arms"]] == [
            "baseline",
            "baseline-again",
            "aided",
        ]
        assert "| `baseline` | `baseline-again` | `aided` |" in render([found])

    # The same experiment in another folder.
    again, _ = _run(lab, tmp_path / "two" / "e1")
    assert _without_times(again) == _without_times(done)
    assert again.registration_sha256 == done.registration_sha256


def test_an_arm_that_crashes_is_a_failure_with_its_reason_and_the_others_go_on(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    # The program stops before it asks a model, because it has no such option.
    lab.settings["arms"]["aided"]["setup"] = {"options": ["--no-such-option"]}
    lab.write_down()
    done, _ = _run(lab, tmp_path / "out" / "e1")
    (crashed,) = done.of("aided")
    assert (crashed.outcome, crashed.incident) == ("crashed", False)
    assert crashed.why is not None and crashed.why.startswith("ERR_PRODUCT")
    assert [item.outcome for item in done.of("baseline")] == ["solved"]
    # It asked no model, so its tokens are known: none. To use nothing and to fail is no win.
    assert (crashed.fresh_tokens, crashed.usd) == (0, 0.0)
    assert done.verdict("aided")[0] != "win"
    (told,) = plain(done)["left_out"]
    assert (told["arm"], told["counts_as_failure"]) == ("aided", True)


def test_an_arm_that_takes_too_long_is_stopped_and_counts_as_a_failure(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    # The played model answers after ten minutes, and nobody waits that long.
    pace = {"answer_ms": 600_000, "token_ms": 0, "at_once": 9, "slower": 0}
    lab.settings["played"]["pace"] = pace
    lab.settings["limits"]["time_limit_s"] = 5
    lab.write_down()
    out = tmp_path / "out" / "e1"
    base = short_base(Bench(out, print).token)
    done, _ = _run(lab, out)
    assert [(item.outcome, item.incident) for item in done.attempts] == [("timeout", False)] * 4
    shown = plain(done)
    assert [(arm["timed_out"], arm["solved"]) for arm in shown["arms"]] == [(1, 0)] * 3
    assert {(item["why"], item["counts_as_failure"]) for item in shown["left_out"]} == {
        ("it was stopped, because its 5 s were over", True)
    }
    assert "| ran out of time | 1 | 1 | 1 |" in render([done])
    assert done.verdict("aided")[0] == "undecided"
    assert at_work(base.name) == []


def test_an_attempt_above_its_limit_of_tokens_is_no_success_and_says_so(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.settings["limits"]["token_limit"] = 500
    lab.write_down()
    done, _ = _run(lab, tmp_path / "out" / "e1")
    # The answers are right, and each attempt needs some thousand tokens.
    assert [item.outcome for item in done.attempts] == ["failed"] * 4
    assert {item.why for item in done.attempts} == {"it used more than its 500 tokens"}


def _no_file(lab: Lab) -> None:
    (lab.folder / "played" / "en-size.json").unlink()


def _other_words(lab: Lab) -> None:
    lab.prompts["en-size"] += " Now."
    lab.write_down()


@pytest.mark.parametrize("breaks", [_no_file, _other_words])
def test_a_missing_recording_is_found_before_anything_is_registered(
    tmp_path: Path, breaks: Callable[[Lab], None]
) -> None:
    lab = Lab(tmp_path)
    breaks(lab)
    out = tmp_path / "out" / "e1"
    with pytest.raises(ExperimentError, match="en-size") as refused:
        _run(lab, out)
    assert refused.value.code == "ERR_RECORDING_MISSING"
    assert not out.exists()


def test_a_recording_with_a_gap_gives_no_result_at_all(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.turns["el-price"] = [{**says(answer(41)), "when": {"contains": "nobody says this"}}]
    lab.write_down()
    out = tmp_path / "out" / "e1"
    with pytest.raises(ExperimentError, match="ERR_RECORDING_GAP") as refused:
        _run(lab, out)
    assert refused.value.code == "ERR_EXPERIMENT_RECORDING"
    assert not (out / RESULT_FILE).exists()


def test_what_an_experiment_counts_beside_the_usual_numbers(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.turns["el-price"] = [
        {**calls("bash", command="ls"), "when": {"turn": 1}},
        {**calls("read", path="notes/τιμή.txt"), "when": {"turn": 2}},
        {**says(f"Ποιο εννοείς;\n{answer(None, 'question')}"), "when": {"turn": 3}},
    ]
    lab.write_down()
    done, _ = _run(lab, tmp_path / "out" / "e1")
    (item,) = done.of("baseline")
    # It asked back although the task was clear, and it had looked twice.
    assert item.outcome == "failed"
    assert item.specials == {"false_blocks": 1.0, "needless_calls": 1.0}


def test_a_tool_that_another_tool_runs_is_one_call_of_the_model(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.settings["specials"] = ["wrong_choices", "missed_choices", "needless_calls"]
    lab.settings["played"]["core_tools"] = ["read", "edit", "write", "bash"]
    lab.settings["arms"]["aided"]["setup"] = {"flags": ["tools.deferral"]}
    lab.settings["tasks"]["en-size"]["right_tools"] = ["code_search"]
    lab.settings["quick_task"] = "en-size"
    # The model that has the wrong tool at hand calls it. The other one looks for the right one.
    lab.turns["en-size"] = [
        {**says(f"It is 7.\n{answer(7)}"), "when": {"contains": NOTHING_FOUND}},
        {**calls("run_status"), "when": {"turn": 1, "contains": "[offered] run_status\n"}},
        {**says(f"It is 7.\n{answer(7)}"), "when": {"turn": 2, "contains": '"state"'}},
        {**calls("tool_search", load=["code_search"]), "when": {"turn": 1}},
        {
            **calls("tool_search", call="code_search", arguments={"text": "size"}),
            "when": {"turn": 2},
        },
    ]
    lab.write_down()
    done, _ = _run(lab, tmp_path / "out" / "e1")
    ((wrong,), (right,)) = done.of("baseline"), done.of("aided")
    assert (wrong.calls, wrong.specials) == (
        1,
        {"wrong_choices": 1.0, "missed_choices": 1.0, "needless_calls": 0.0},
    )
    assert (right.calls, right.specials) == (
        2,
        {"wrong_choices": 0.0, "missed_choices": 0.0, "needless_calls": 1.0},
    )


def test_earlier_work_is_done_once_and_is_a_cost_of_its_own(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.add_earlier_work(3)
    lab.write_down()
    out = tmp_path / "out" / "e1"
    done, told = _run(lab, out)
    assert done.preparation is not None
    assert (done.preparation["what"], done.preparation["runs"]) == (
        "a home with a few questions",
        3,
    )
    assert done.preparation["usd"] > 0
    assert done.preparation["elapsed_ms"] > 0
    # It comes after the registration and before the first attempt, and no attempt counts it.
    order = [next(n for n, text in enumerate(told) if word in text) for word in ORDER]
    assert order == sorted(order)
    assert [(item.outcome, item.turns, item.helpers) for item in done.attempts] == [
        ("solved", 2, 0)
    ] * 4
    assert "3 runs before it for a home with a few questions" in render([done])

    # The same again finds it finished. The home is still the one from before.
    made = (out / "prepared.json").read_bytes()
    again, told = _run(lab, out)
    assert not any("earlier work" in text for text in told)
    assert (out / "prepared.json").read_bytes() == made
    assert again.preparation == done.preparation

    # Somebody has worked in that home since then, so it is not what the attempts began with.
    (out / "prepared" / "home" / "config" / "limits.json").write_text("{}", encoding="utf-8")
    with pytest.raises(ExperimentError, match="earlier work") as refused:
        _run(lab, out)
    assert refused.value.code == "ERR_EXPERIMENT_CHANGED"


def test_earlier_work_that_cannot_be_played_gives_no_result(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.add_earlier_work(1)
    lab.warm_up[0]["turns"][1]["when"] = {"contains": "nobody says this"}
    lab.write_down()
    out = tmp_path / "out" / "e1"
    with pytest.raises(ExperimentError, match="ERR_RECORDING_GAP") as refused:
        _run(lab, out)
    assert refused.value.code == "ERR_EXPERIMENT_RECORDING"
    assert not (out / "earlier").exists()


ORDER = ("registered as", "the earlier work", "the earlier run", "the main run")
CHANGES: list[tuple[str, Callable[[Lab], Any], str]] = [
    ("the rule of a win", lambda lab: lab.settings.update(win="Any gain at all."), "win"),
    ("the target", lambda lab: lab.settings["measure"].update(target=0.5), "measure"),
    ("the played answers", lambda lab: lab.turns["en-size"].append(says("x")), "played answers"),
]


@pytest.mark.parametrize(
    ("change", "word"),
    [
        (lambda lab: lab.turns["el-price"].append(says("x")), "played answers changed"),
        (lambda lab: lab.settings["arms"]["aided"].update(setup={}), r"the settings \(arms\)"),
    ],
)
def test_a_change_while_it_runs_gives_no_result(
    tmp_path: Path, change: Callable[[Lab], Any], word: str
) -> None:
    """The attempts after the change are not the ones that were registered."""
    lab, out = Lab(tmp_path), tmp_path / "out" / "e1"
    told: list[str] = []

    def tell(text: str) -> None:
        told.append(text)
        if "the main run" in text:
            change(lab)
            lab.write_down()

    with pytest.raises(ExperimentError, match=word) as refused:
        run_experiment(load_experiment(lab.root, "e1"), Bench(out, tell, quick=True))
    assert refused.value.code == "ERR_EXPERIMENT_CHANGED"
    assert any("the main run" in text for text in told)
    assert not (out / RESULT_FILE).exists()


def test_every_program_that_an_attempt_runs_is_registered(tmp_path: Path) -> None:
    """Each of these was seen at work in an attempt, or is loaded by one that was."""
    files = {
        file for part in covered(load_experiment(Lab(tmp_path).root, "e1")) for file in part.files
    }
    for name in (
        "evals/experiments/arm.ts",
        "packages/cli/src/work/assemble.ts",
        "packages/testkit/src/index.ts",
        "vendor/pi-agent/src/index.ts",
        "python/harness_memory/__main__.py",
        "defaults/permissions/default.toml",
        "pnpm-lock.yaml",
        "uv.lock",
    ):
        assert ROOT / name in files, name
    beside = kernel_binary().parent
    assert {beside / "harness-kernel", beside / "harness-code"} <= files
    assert not [path for path in files if "node_modules" in path.parts or path.suffix == ".pyc"]


def test_settings_that_change_after_the_registration_are_refused(tmp_path: Path) -> None:
    out = tmp_path / "out" / "e1"
    lab = Lab(tmp_path)
    first, _ = _run(lab, out)
    kept = (out / RESULT_FILE).read_bytes()
    for name, change, word in CHANGES:
        other = Lab(tmp_path / name)
        change(other)
        other.write_down()
        with pytest.raises(ExperimentError, match=word) as refused:
            _run(other, out)
        assert refused.value.code == "ERR_EXPERIMENT_CHANGED"
    # The number of repetitions is a part of it too.
    with pytest.raises(ExperimentError, match="number of tasks or repetitions"):
        _run(lab, out, quick=False)
    # Somebody writes the registration anew by hand. The kernel still has the first one.
    other = Lab(tmp_path / "by hand")
    other.settings["win"] = "Any gain at all."
    other.write_down()
    _run(other, tmp_path / "elsewhere" / "e1")
    (out / FILE).write_bytes((tmp_path / "elsewhere" / "e1" / FILE).read_bytes())
    with pytest.raises(ExperimentError, match="not what the kernel has registered") as refused:
        _run(other, out)
    assert refused.value.code == "ERR_EXPERIMENT_CHANGED"
    # Somebody takes the registration away, with its kernel. A new one would be later than the
    # attempts, and the page says that it was before them.
    (out / FILE).unlink()
    remove_tree(out / HOME)
    with pytest.raises(ExperimentError, match="attempts without their registration") as refused:
        _run(lab, out)
    assert refused.value.code == "ERR_EXPERIMENT_CHANGED"
    assert not (out / FILE).exists()
    # Nothing of the first run was touched.
    assert (out / RESULT_FILE).read_bytes() == kept
    assert json.loads(kept)["registration_sha256"] == first.registration_sha256
