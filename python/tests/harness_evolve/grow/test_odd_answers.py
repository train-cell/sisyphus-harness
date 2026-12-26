"""What a model can write that no reader expects (plan §10.7, H10). Every answer ends as a pack or
as a plain no: nothing falls over, nothing is written that is no JSON, and the trial has an end."""

from __future__ import annotations

import json
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow import words
from harness_evolve.grow.battery import kind_of, ours_for
from harness_evolve.grow.grow import Grown, NoGrowth, grow_for
from harness_evolve.grow.plugin import MOST_TOKENS, NO_TEXT, files_for, pack_of
from harness_evolve.observe.cases import Case
from harness_evolve.propose.operators import Say
from harness_evolve.propose.writer import UNFIT
from harness_memory.distill.clean import private_in
from harness_protocol.client import KernelError
from harness_protocol.reader import MAX_DEPTH, parse_strict
from tests.harness_evolve.grow.grow_support import (
    ENTRY,
    IMITATES,
    NEGATIVE,
    POSITIVE,
    TOOLS,
    a_writer,
    able,
    asks,
    cases_json,
    folder_at,
    grow,
    played_answer,
    played_files,
    played_text,
    staged,
    wordy_files,
)
from tests.harness_evolve.grow.test_plugin import rows, schema, tool, with_text
from tests.harness_evolve.propose.propose_support import Desk, desk, held_tokens, used_tokens
from tests.harness_memory.memory_support import PATIENCE_S

__all__ = ["desk"]

KNOWN = TOOLS[0]["input_schema"]["properties"]
ANSWER = '{"result": 3}'


def beside(**one: Any) -> str:
    """The tools, with one argument more."""
    return schema(properties={**KNOWN, "other": one})


def given(text: str) -> str:
    """The cases, with this JSON as the input of a wrong one."""
    kept = cases_json()
    assert '"input": 7' in kept
    return kept.replace('"input": 7', f'"input": {text}', 1)


def answered(text: str) -> str:
    kept = cases_json()
    assert ANSWER in kept
    return kept.replace(ANSWER, text, 1)


def nested(levels: int) -> str:
    return "[" * levels + "]" * levels


# What a case may have: the file, its list and the case are three levels of it.
DEEPEST = MAX_DEPTH - 3
# As a model writes them: with the escapes of JSON, which only the reader of the file sees through.
HALF, OTHER_HALF = "\\ud800", "\\udc00"
FALLS: dict[str, tuple[dict[str, str], str, str]] = {
    "a type that is a list": (
        {"tools": with_text(type=["string"], maxLength=5)}, NO_TEXT, "limits"),
    "a list in required": ({"tools": schema(required=[["text"]])}, NO_TEXT, "requires"),
    "half a letter in the program": ({"entry": f"{ENTRY}// \ud800\n"}, NO_TEXT, "no JSON"),
    "half a letter in an answer": (
        {"cases": answered(f'{{"result": 3, "x": "{HALF}"}}')}, NO_TEXT, "no JSON"),
    "a number without an end": ({"cases": given("1e999")}, NO_TEXT, "no JSON"),
}  # fmt: skip


@pytest.mark.parametrize(
    ("changed", "code", "says"),
    [
        *FALLS.values(),
        ({"tools": with_text(type={"a": 1}, maxLength=5)}, NO_TEXT, "limits"),
        ({"tools": schema(required=[{"text": 1}])}, NO_TEXT, "requires"),
        # A schema with a name twice is refused by services of models, and with it every request.
        ({"tools": schema(required=["text", "text"])}, NO_TEXT, "twice"),
        ({"cases": given(f'"{OTHER_HALF}"')}, NO_TEXT, "no JSON"),
        ({"cases": given(f'{{"{HALF}": 1}}')}, NO_TEXT, "no JSON"),
        ({"cases": answered('{"result": -1e999}')}, NO_TEXT, "no JSON"),
        # JavaScript reads this as infinite.
        ({"cases": given("9" * 400)}, NO_TEXT, "no JSON"),
        ({"cases": given(nested(DEEPEST + 1))}, NO_TEXT, "no JSON"),
        ({"cases": given(nested(20_000))}, NO_TEXT, "no JSON"),
        # What a session pays for and a model reads, in one line and with an end.
        ({"tools": beside(type="boolean", description="a" * 401)}, NO_TEXT, "limits"),
        ({"tools": beside(type="boolean", description="one\ntwo")}, NO_TEXT, "limits"),
        ({"tools": beside(type="string", enum=["a", "a"])}, NO_TEXT, "limits"),
        ({"tools": beside(type="string", enum=["a\nb"])}, NO_TEXT, "limits"),
        ({"tools": beside(type="string", enum=["a" * 101])}, NO_TEXT, "limits"),
        ({"tools": beside(type="string", enum=[str(k) for k in range(51)])}, NO_TEXT, "limits"),
        ({"tools": beside(type="string", enum=[["a"]])}, NO_TEXT, "limits"),
        # A whole number that is below 0.5 - 1 is none, so no case can go beyond this limit.
        ({"tools": beside(type="integer", minimum=0.5, maximum=3)}, NO_TEXT, "limits"),
        # An escape hides nothing: what counts is the text that everybody reads afterwards.
        ({"tools": tool(description="at https:QQx.org").replace("QQ", "\\/\\/")}, UNFIT, "address"),
        ({"cases": given('"https:\\/\\/example.com"')}, UNFIT, "address"),
        ({"cases": given('"reader\\u0040example.com"')}, UNFIT, "in it"),
        ({"cases": given('{"reader\\u0040example.com": 1}')}, UNFIT, "in it"),
        ({"cases": given('"..\\/..\\/x"')}, UNFIT, "path of the harness"),
        ({"cases": given('"\\u0416"')}, UNFIT, "Greek or Latin"),
        # Three files with room for one.
        ({"entry": f"{ENTRY}//{'x' * 40_000}\n", "cases": given(f'"{"y" * 9_000}"')}, UNFIT,
         "50000 letters"),
    ],
)  # fmt: skip
def test_an_odd_answer_is_refused_like_every_other_one(
    changed: dict[str, str], code: str, says: str
) -> None:
    with pytest.raises(EvolveFailure) as refused:
        pack_of(json.dumps(played_files(**changed)))
    assert refused.value.code == code and says in refused.value.message, refused.value.message


@pytest.mark.parametrize(
    "changed",
    [
        {"cases": given(nested(DEEPEST))},
        {"cases": given("1e300")},
        {"cases": given('"\\ud83d\\ude00"')},
        {"cases": given('"\\u0000"')},
        # 5.0 and 5 are the same number for the program of the pack, so they are for us.
        {"cases": cases_json(positive=rows(POSITIVE, 3, asks("a\nb\nc\nd", limit=5.0), 4))},
        {"tools": beside(type="string", enum=["€", "km"], description="Η μονάδα")},
    ],
)
def test_what_is_only_unusual_is_a_pack_whose_files_every_program_can_read(
    changed: dict[str, str],
) -> None:
    files = files_for(pack_of(played_text(**changed)), "toolpack-x", "en", MOST_TOKENS)
    for name in ("cases.json", "tools.json", "organ.json"):
        parse_strict(files[name].decode())


def test_the_same_number_in_two_forms_is_one_input() -> None:
    twice = rows(NEGATIVE, 9, asks(5.0), "ERR_ARG_TYPE")
    with pytest.raises(EvolveFailure) as refused:
        pack_of(played_text(cases=cases_json(negative=twice)))
    assert "different inputs" in refused.value.message


def test_an_argument_with_the_name_of_our_wrong_one_makes_no_right_input_wrong() -> None:
    names = ("force", "force_1", "force_2")
    tools = [
        {
            **TOOLS[0],
            "input_schema": {
                **TOOLS[0]["input_schema"],
                "properties": {**KNOWN, **{name: {"type": "boolean"} for name in names}},
            },
        }
    ]
    positive = [{"case_id": "p", "input": asks("a"), "answer": {"result": 1}}]
    ours = ours_for(tools, positive)
    assert [one["case_id"] for one in ours if not kind_of(one["input"], tools)] == []
    [unknown] = [one for one in ours if one["case_id"].endswith("unknown-argument")]
    assert unknown["refuse"] == "ERR_FIELD" == kind_of(unknown["input"], tools)


@pytest.mark.parametrize("text", ["a." * 50_000, "ab" * 50_000, "+1" * 50_000])
def test_a_long_text_is_looked_through_once(text: str) -> None:
    """Each sign was the beginning of an address, so twice the text took four times as long: half a
    minute for the longest one. The time is the one of this process, whatever else works."""
    began = time.process_time()
    assert private_in(text) == []
    assert private_in(f"{text} reader@example.com") == ["a mail address"]
    assert time.process_time() - began < 5


# ---------- the trial of such an answer ----------


@pytest.mark.parametrize("name", FALLS)
def test_the_trial_of_an_odd_answer_ends_and_its_money_goes_back(
    desk: Desk, tmp_path: Path, name: str
) -> None:
    changed, code, _ = FALLS[name]
    case = able(desk)
    answer = {**played_answer(), "text": json.dumps(played_files(**changed))}
    outcome = grow(desk, a_writer(folder_at(tmp_path, "odd"), answer), case)
    assert isinstance(outcome, NoGrowth) and outcome.code == code, outcome
    assert "what the model wrote cannot be used" in outcome.why, outcome
    is_over(desk, tmp_path, used=900)


def test_a_pack_that_costs_every_session_too_much_is_refused_before_it_is_stored(
    desk: Desk, tmp_path: Path
) -> None:
    """The length of each description is allowed. The kernel counts what all of them cost."""
    case = able(desk)
    files = wordy_files()
    long = [{**one, "description": IMITATES} for one in json.loads(files["tools.json"])]
    answer = played_answer(files | {"tools.json": json.dumps(long)})
    outcome = grow(desk, a_writer(folder_at(tmp_path, "dear"), answer), case)
    assert isinstance(outcome, NoGrowth) and outcome.code == UNFIT, outcome
    assert f"tokens, and {MOST_TOKENS} are allowed" in outcome.why, outcome
    is_over(desk, tmp_path, used=900)


def is_over(made: Desk, folder: Path, used: int) -> None:
    """Nothing waits, nothing is held, what was used is charged, and nobody goes on with it."""
    assert staged(made) == []
    assert held_tokens(made) == (0, 0)
    assert used_tokens(made) == used
    runs = made.system.call("run.list", {"open": True, "limit": 100})["runs"]
    assert [run["run_id"] for run in runs if run["run_id"].startswith("evolve-")] == []
    assert list((made.home / "candidates").glob("*.answer.*")) == []


def told_until(text: Say, problem: Exception) -> Callable[[str], None]:
    """Who shows the steps, and falls over at this one. It stands in: a screen, outside of us."""
    begins = {one.split("{")[0] for one in text}

    def shows(said: str) -> None:
        if any(said.startswith(one) for one in begins):
            raise problem

    return shows


def test_a_fault_that_nobody_expects_ends_the_trial_and_is_told_as_a_fault(
    desk: Desk, tmp_path: Path
) -> None:
    """The next call would read the same answer and fall over at the same place, for days."""
    case, folder = able(desk), folder_at(tmp_path, "fault")
    with pytest.raises(LookupError, match="no such colour"):
        grow_with(desk, folder, case, told_until(words.ANSWERED, LookupError("no such colour")))
    is_over(desk, tmp_path, used=900)


def test_a_fault_of_the_computer_keeps_the_answer_that_was_paid(desk: Desk, tmp_path: Path) -> None:
    """A closed window or a full disk says nothing against the answer. The trial and its money wait
    for the same call, or for its last day."""
    case, folder = able(desk), folder_at(tmp_path, "closed")
    with pytest.raises(BrokenPipeError):
        grow_with(desk, folder, case, told_until(words.ANSWERED, BrokenPipeError()))
    assert staged(desk) == [] and used_tokens(desk) == 900
    assert held_tokens(desk)[0] > 0

    second = folder_at(tmp_path, "second")
    outcome = grow(desk, a_writer(second), case)
    assert isinstance(outcome, Grown), outcome
    assert not (second / "asked.json").exists()
    assert used_tokens(desk) == 900


# Another program writes into the ledger, for longer than the kernel waits for it (5 seconds), and
# ends while the kernel waits a second time.
HOLDS = """
import sqlite3, sys, time
ledger = sqlite3.connect(sys.argv[1], isolation_level=None)
ledger.execute("BEGIN IMMEDIATE")
print("held", flush=True)
time.sleep(7.5)
"""


def test_a_kernel_that_can_do_it_later_does_not_cost_the_answer(desk: Desk, tmp_path: Path) -> None:
    """The kernel says itself that the same call can be made again. That is no word against what the
    model wrote, so nobody pays for a second answer, and nobody waits for a day."""
    case, folder = able(desk), folder_at(tmp_path, "locked")
    begun: list[subprocess.Popen[bytes]] = []

    def shows(said: str) -> None:
        if said.startswith(words.ANSWERED[0].split("{")[0]):
            command = [sys.executable, "-c", HOLDS, str(desk.home / "state" / "ledger.sqlite")]
            begun.append(subprocess.Popen(command, stdout=subprocess.PIPE))
            assert begun[0].stdout is not None and begun[0].stdout.readline() == b"held\n"

    try:
        with pytest.raises(KernelError) as refused:
            grow_with(desk, folder, case, shows)
        assert (refused.value.code, refused.value.retry) == ("ERR_LOCKED", "safe")
    finally:
        for holder in begun:
            holder.communicate(timeout=PATIENCE_S)

    second = folder_at(tmp_path, "second")
    outcome = grow(desk, a_writer(second), case)
    assert isinstance(outcome, Grown), outcome
    assert not (second / "asked.json").exists()
    assert used_tokens(desk) == 900


def grow_with(made: Desk, folder: Path, case: Case, shows: Callable[[str], None]) -> None:
    grow_for(
        made.system, made.home, made.clock, case, writer=a_writer(folder), progress=shows
    )  # fmt: skip
