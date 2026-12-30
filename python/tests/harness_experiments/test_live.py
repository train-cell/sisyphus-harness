"""An experiment with a model of the person (plan §11.4, §11.6). The command, the Arena, the arm,
the kernel and the program are the real ones, and no request leaves this computer.

stands in: the model, played by a server at an address of its own (`a_server.py`)."""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.live import EARLIER_WORK, earlier_work
from harness_experiments.report import Shelf, store
from tests.harness_experiments.a_server import (
    USED,
    Said,
    Turn,
    a_home,
    a_server,
    at_a_terminal,
    env_of,
    gives_up,
    number_in,
)
from tests.harness_experiments.lab import PRICE, Lab, at_work, calls

RUN = (sys.executable, "-m", "harness_experiments", "run")
ENOUGH = ("--max-tokens", "9000000", "--max-minutes", "900")
READ, CACHED, WRITTEN = USED
# One answer by the prices of `PRICE`, in dollars.
AN_ANSWER = ((READ - CACHED) * 1 + CACHED * 0.1 + WRITTEN * 4) / 1_000_000
# The token limit of e1 and one whole answer more, all of it at the dearest price.
AN_ATTEMPT = (50_000 + 2_000) * 4 / 1_000_000


def _asks(home: Path, out: Path, *words: str, says: str = "yes") -> Said:
    return at_a_terminal([*RUN, *words, "--out", str(out)], env_of(home), says)


def _arms(said: Said) -> list[dict[str, Any]]:
    assert said.code == 0, said.told
    (found,) = said.json()["experiments"]
    arms: list[dict[str, Any]] = found["arms"]
    return arms


def test_a_model_of_the_person_does_the_tasks_after_a_yes(tmp_path: Path) -> None:
    out = tmp_path / "out"
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, {"id": "one"})
        before = sorted(path.name for path in home.rglob("*"))
        said = _asks(home, out, "e1", "--quick", "--model", "here/one", *ENOUGH)
    arms = _arms(said)
    assert (said.json()["status"], said.json()["experiments"][0]["asked"]) == (
        "verified-live",
        ["here/one"],
    )
    # One task, once for the earlier run and once with each of three arms, and one answer in each.
    assert played.asked == ["one"] * 4
    assert number_in(said.told, "attempts") == 4
    assert number_in(said.told, "calls") >= 4
    assert "on this computer. Nothing was sent yet" in said.told
    assert "no money" in said.told
    for arm in arms:
        assert (arm["attempts"], arm["turns"], arm["usd"], arm["incidents"]) == (1, 1, 0, 0)
        counts = (arm["fresh_tokens"], arm["cached_tokens"], arm["output_tokens"])
        assert counts == (READ - CACHED, CACHED, WRITTEN)
    # Nobody has worked in the home of the person, and what was read there lies nowhere else.
    assert sorted(path.name for path in home.rglob("*")) == before
    assert played.url not in "".join(
        path.read_text(encoding="utf-8", errors="replace") for path in out.glob("*/*.json")
    )
    # The page of the project is about played models, and this result does not come into it.
    with pytest.raises(ExperimentError, match="here/one"):
        store(out, Shelf.below(tmp_path / "shelf"))
    assert not (tmp_path / "shelf").exists()


FREE, PAID = {"id": "one"}, {"id": "one", "price": PRICE}
A_DAY = {"day": {"max_cost_usd": 5}}
Refusal = tuple[dict[str, Any], dict[str, Any], tuple[str, ...], str, str]
REFUSALS: dict[str, Refusal] = {
    "no budget": (FREE, {}, (), "ERR_EXPERIMENT_BUDGET", "you have named none"),
    "free, and no minutes": (
        *(FREE, {}, ("--max-tokens", "900000")),
        *("ERR_EXPERIMENT_BUDGET", "--max-tokens N and --max-minutes N"),
    ),
    "free, and only dollars": (
        *(FREE, {}, ("--max-cost", "5")),
        *("ERR_EXPERIMENT_BUDGET", "costs nothing"),
    ),
    "paid, and no dollars": (PAID, A_DAY, ENOUGH, "ERR_EXPERIMENT_BUDGET", "--max-cost USD"),
    "no room for one attempt": (
        *(PAID, A_DAY, ("--max-cost", "0.2")),
        *("ERR_EXPERIMENT_SPENT", "no room for another attempt"),
    ),
    "the limits of the person forbid money": (
        *(PAID, {}, ("--max-cost", "5")),
        *("ERR_EXPERIMENT_MODEL", "limits.json"),
    ),
    "the limits of the person end an attempt": (
        *(PAID, {"day": {"max_cost_usd": 0.05}}, ("--max-cost", "5")),
        *("ERR_EXPERIMENT_MODEL", "less than one attempt with here/one may need"),
    ),
    "a second model that nobody needs": (
        *(FREE, {}, ("--small", "here/one", *ENOUGH)),
        *("ERR_EXPERIMENT_MODEL", "leave --small out"),
    ),
}


@pytest.mark.parametrize("name", REFUSALS)
def test_what_is_missing_is_said_before_anything_is_asked(name: str, tmp_path: Path) -> None:
    model, limits, words, code, why = REFUSALS[name]
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, model, **limits)
        said = _asks(home, tmp_path / "out", "e1", "--quick", "--model", "here/one", *words)
    assert (said.code, said.out, played.calls) == (2, "", 0), said.told
    assert code in said.told and why in " ".join(said.told.split())
    assert not (tmp_path / "out").exists()


@pytest.mark.parametrize(
    ("words", "why"),
    [
        (("e1", "--model", "here/nobody", *ENOUGH), 'there is no model "here/nobody"'),
        (("all", "--model", "here/one", *ENOUGH), "one experiment at a time"),
        (("e1", "--max-cost", "5"), "name it with --model"),
        (("e3", "--model", "here/one", *ENOUGH), "Name the large one with --model"),
        (("e1", "--model", "here/one", "--max-cost=-1"), "a number above 0"),
        (("e1", "--model", "here/one", "--max-cost", "nan"), "a number above 0"),
        (("e1", "--model", "here/one", "--max-tokens", "1.5"), "a whole number"),
    ],
)
def test_words_that_do_not_fit_are_refused(
    words: tuple[str, ...], why: str, tmp_path: Path
) -> None:
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, FREE)
        said = _asks(home, tmp_path / "out", *words)
    assert (said.code, played.calls) == (2, 0)
    assert why in said.told
    assert not (tmp_path / "out").exists()


@pytest.mark.parametrize("answer", ["no", "", "y", "yes please"])
def test_only_a_yes_begins(answer: str, tmp_path: Path) -> None:
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, FREE)
        words = ("e1", "--quick", "--model", "here/one", *ENOUGH)
        said = _asks(home, tmp_path / "out", *words, says=answer)
    assert (said.code, said.out, played.calls) == (2, "", 0)
    assert "ERR_EXPERIMENT_NO" in said.told
    assert not (tmp_path / "out").exists()


def test_nobody_at_a_terminal_begins_nothing_whatever_comes_through_the_pipe(
    tmp_path: Path,
) -> None:
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, FREE)
        command = [*RUN, "e1", "--quick", "--model", "here/one", *ENOUGH]
        said = subprocess.run(
            [*command, "--out", str(tmp_path / "out")],
            env=env_of(home),
            input="yes\n",
            capture_output=True,
            text=True,
        )
    assert (said.returncode, said.stdout, played.calls) == (2, "", 0)
    assert "ERR_EXPERIMENT_YES" in said.stderr
    # What it would have asked stands there all the same.
    assert number_in(said.stderr, "attempts") == 4
    assert not (tmp_path / "out").exists()


def test_it_stops_before_the_budget_is_used_up_and_a_higher_one_goes_on(tmp_path: Path) -> None:
    out, words = tmp_path / "out", ("e1", "--quick", "--model", "here/one", "--max-cost")
    # Room for one attempt that needs the most, and for two more that need what they really do.
    low = f"{AN_ATTEMPT + 2.5 * AN_ANSWER:.6f}"
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, PAID, **A_DAY)
        first = _asks(home, out, *words, low)
        assert (first.code, first.out, played.calls) == (2, "", 3), first.told
        assert "ERR_EXPERIMENT_SPENT" in first.told
        assert f"${3 * AN_ANSWER:.4f} of" in first.told
        # The same budget once more has no more room, and nobody is even asked for a yes.
        again = _asks(home, out, *words, low)
        assert (again.code, played.calls) == (2, 3)
        assert "Type yes" not in again.told
        # The dollars of the whole look are said, and what was used before.
        assert "3 attempts were made before" in again.told
        assert f"and ${4 * AN_ATTEMPT:,.2f}" in again.told
        done = _asks(home, out, *words, "1")
    arms = _arms(done)
    assert played.calls == 4
    assert [arm["attempts"] for arm in arms] == [1, 1, 1]
    assert [arm["usd"] for arm in arms] == pytest.approx([AN_ANSWER] * 3)


def test_a_server_that_does_not_count_uses_up_the_budget_and_the_numbers_stay_unknown(
    tmp_path: Path,
) -> None:
    with a_server(gives_up, counts=False) as played:
        home = a_home(tmp_path, played.url, PAID, **A_DAY)
        words = ("e1", "--quick", "--model", "here/one", "--max-cost", "5")
        said = _asks(home, tmp_path / "out", *words)
        arms = _arms(said)
        assert played.calls == 4
        assert {(arm["fresh_tokens"], arm["usd"]) for arm in arms} == {(None, None)}
        # Its next start says that every request counts with the most that it can have used.
        told = _asks(home, tmp_path / "out", *words).told
    before = told.split("were made before")[1]
    assert number_in(before, "tokens") > 4 * (READ + WRITTEN)
    dollars = re.search(r"\$([\d.]+)", before)
    assert dollars is not None and float(dollars.group(1)) > 4 * AN_ANSWER


def test_a_model_that_goes_away_stops_it_and_counts_against_no_arm(tmp_path: Path) -> None:
    out, words = tmp_path / "out", ("e1", "--quick", "--model", "here/one", *ENOUGH)
    is_gone = False

    def answer(words: str) -> Turn | int:
        return 503 if is_gone and played.calls > 1 else gives_up(words)

    with a_server(answer) as played:
        home = a_home(tmp_path, played.url, FREE)
        is_gone = True
        first = _asks(home, out, *words)
        assert (first.code, first.out) == (2, ""), first.told
        assert "ERR_EXPERIMENT_BROKE_OFF" in first.told
        assert "the model could not be asked" in first.told
        # Only the attempt that has met it: the others would all be missing for the same reason.
        assert (_begun(out / "e1" / "earlier"), _begun(out / "e1" / "main")) == (1, 1)
        is_gone = False
        done = _asks(home, out, *words)
    assert done.code == 0, done.told
    (found,) = done.json()["experiments"]
    assert sum(arm["incidents"] for arm in found["arms"]) == 1
    assert [arm["attempts"] for arm in found["arms"]] == [1, 1, 1]
    (lost,) = found["left_out"]
    assert (lost["part"], lost["counts_as_failure"]) == ("main", False)
    assert "the model could not be asked" in lost["why"]


def _begun(run: Path) -> int:
    lines = (run / "attempts.jsonl").read_text(encoding="utf-8").splitlines()
    return [json.loads(line)["event"] for line in lines].count("start")


def test_without_the_earlier_run_nothing_more_is_paid_for(tmp_path: Path) -> None:
    out, words = tmp_path / "out", ("e1", "--quick", "--model", "here/one", *ENOUGH)
    is_gone = True

    def answer(words: str) -> Turn | int:
        return 503 if is_gone else gives_up(words)

    with a_server(answer) as played:
        home = a_home(tmp_path, played.url, FREE)
        first = _asks(home, out, *words)
        assert (first.code, _begun(out / "e1" / "earlier")) == (2, 1), first.told
        assert "Begin anew with another --out" in first.told
        assert not (out / "e1" / "main" / "evidence").exists()
        is_gone, before = False, played.calls
        # It says so again, and asks neither the person nor the model.
        again = _asks(home, out, *words)
    assert (again.code, played.calls) == (2, before)
    assert "ERR_EXPERIMENT_BROKE_OFF" in again.told and "Type yes" not in again.told


def test_an_attempt_that_is_too_slow_still_says_what_it_has_used(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.settings["limits"] = {"time_limit_s": 40, "token_limit": 50_000}
    lab.write_down()
    is_over = threading.Event()

    def slow(words: str) -> Turn:
        # The first request is answered at once, and the second one never.
        if '"role": "tool"' in words:
            is_over.wait(120)
        return calls("bash", command="ls notes")

    words = ("e1", "--here", str(lab.root), "--quick", "--model", "here/one", *ENOUGH)
    with a_server(slow) as played:
        home = a_home(tmp_path, played.url, FREE)
        said = _asks(home, tmp_path / "out", *words)
        is_over.set()
    for arm in _arms(said):
        assert (arm["timed_out"], arm["incidents"], arm["turns"]) == (1, 0, 1)
        # One answer is known. What the other request has used counts for the budget.
        assert (arm["fresh_tokens"], arm["output_tokens"]) == (READ - CACHED, WRITTEN)
    assert _counted(tmp_path / "out" / "e1") > 4 * (READ + WRITTEN)


def test_after_a_kill_the_attempt_that_was_cut_counts_with_the_most(tmp_path: Path) -> None:
    asked, goes_on = threading.Event(), threading.Event()

    def slow(words: str) -> Turn:
        asked.set()
        goes_on.wait(120)
        return gives_up(words)

    out, words = tmp_path / "out", ("e1", "--quick", "--model", "here/one", *ENOUGH)
    with a_server(slow) as played:
        home = a_home(tmp_path, played.url, FREE)

        def kill() -> None:
            assert asked.wait(120)
            (line,) = [one for one in at_work("harness_experiments run") if str(out) in one]
            os.kill(int(line.split()[0]), signal.SIGKILL)

        killer = threading.Thread(target=kill)
        killer.start()
        first = _asks(home, out, *words)
        killer.join()
        assert first.code == -signal.SIGKILL
        goes_on.set()
        until = time.monotonic() + 60
        while [one for one in at_work("arm.ts") if str(out.parent) in one]:
            assert time.monotonic() < until
            time.sleep(0.1)
        done = _asks(home, out, *words)
    assert "1 attempts were made before" in done.told
    assert number_in(done.told.split("were made before")[1], "tokens") == 52_000
    # It was made once more, so nothing is missing in the result.
    assert [arm["attempts"] for arm in _arms(done)] == [1, 1, 1]
    assert played.calls == 5


TASKS_BEFORE = 3


def test_the_earlier_work_is_a_part_of_the_budget_and_goes_on_after_a_stop(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.add_earlier_work(TASKS_BEFORE)
    lab.settings["limits"]["token_limit"] = 50_000
    lab.write_down()
    out = tmp_path / "out"
    here = ("e1", "--here", str(lab.root), "--quick", "--model", "here/one", "--max-cost")
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, PAID, **A_DAY)
        first = _asks(home, out, *here, f"{AN_ATTEMPT + 1.5 * AN_ANSWER:.6f}")
        assert (first.code, played.calls) == (2, 2), first.told
        assert number_in(first.told, "attempts") == TASKS_BEFORE + 4
        assert "ERR_EXPERIMENT_SPENT" in first.told
        assert not list(out.glob("e1/*/attempts.jsonl"))
        done = _asks(home, out, *here, "2")
    assert done.code == 0, done.told
    # None of the tasks was done twice.
    assert played.calls == TASKS_BEFORE + 4
    (found,) = done.json()["experiments"]
    made = found["preparation"]
    assert (made["runs"], made["finished"]) == (TASKS_BEFORE, TASKS_BEFORE)
    assert made["usd"] == pytest.approx(TASKS_BEFORE * AN_ANSWER)
    lines = (out / "e1" / EARLIER_WORK).read_text(encoding="utf-8").splitlines()
    assert [json.loads(line)["event"] for line in lines] == ["begin", "end"] * TASKS_BEFORE
    assert [run["number"] for run in earlier_work(out / "e1").values()] == [1, 2, 3]


def _whole(tmp_path: Path, name: str, *models: dict[str, Any], words: Sequence[str]) -> Said:
    """Every request that the server has got counts for the budget, with what it has really used."""
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, *models, **A_DAY)
        said = _asks(home, tmp_path / "out", name, "--quick", *words)
    assert said.code == 0, said.told
    assert played.calls > 0
    assert played.calls <= number_in(said.told, "calls")
    assert _counted(tmp_path / "out" / name) == played.calls * (READ + WRITTEN)
    return said


def _counted(out: Path) -> int:
    lines = [
        *(
            line
            for path in out.glob("*/evidence/*/stderr")
            for line in path.read_text().splitlines()
        ),
    ]
    used = [json.loads(line)["used"] for line in lines if line.startswith('{"used":')]
    used += [run["used"] for run in earlier_work(out).values()]
    return sum(int(one["tokens"]) for one in used)


def test_e2_shows_the_tools_in_each_of_its_ways_to_a_model_of_the_person(tmp_path: Path) -> None:
    said = _whole(tmp_path, "e2", FREE, words=("--model", "here/one", *ENOUGH))
    assert [arm["turns"] for arm in _arms(said)] == [1] * 4


def test_e3_lets_the_program_choose_between_two_models_of_the_person(tmp_path: Path) -> None:
    cheap = {**PRICE, "input_per_mtok": 0.1, "output_per_mtok": 0.4}
    models = ({"id": "large", "price": PRICE}, {"id": "small", "price": cheap})
    names = ("--model", "here/large", "--small", "here/small", "--max-cost", "5")
    said = _whole(tmp_path, "e3", *models, words=names)
    large, again, by_kind = _arms(said)
    # The small one has finished such tasks before, so the program trusts it with this one.
    chosen = [arm["specials"]["small_chosen"] for arm in (large, again, by_kind)]
    assert chosen == [0, 0, 1]
    assert by_kind["usd"] < large["usd"]
    (found,) = said.json()["experiments"]
    assert found["preparation"]["runs"] == 40
    assert found["asked"] == ["here/large", "here/small"]


def test_e3_needs_models_that_cost_something(tmp_path: Path) -> None:
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, {"id": "large"}, {"id": "small"})
        names = ("--model", "here/large", "--small", "here/small", *ENOUGH)
        said = _asks(home, tmp_path / "out", "e3", *names)
    assert (said.code, played.calls) == (2, 0)
    assert "compares what the tasks cost" in said.told


def test_e4_lets_a_model_of_the_person_read_what_the_memory_has_found(tmp_path: Path) -> None:
    said = _whole(tmp_path, "e4", FREE, words=("--model", "here/one", *ENOUGH))
    arms = _arms(said)
    # The request goes through the program, so it is counted like every other one.
    assert [(arm["turns"], arm["fresh_tokens"]) for arm in arms] == [(1, READ - CACHED)] * 3
    assert [arm["specials"]["found_first_five"] for arm in arms] == [0, 0, 1]


def test_e5_gives_the_pieces_to_so_many_agents_with_a_model_of_the_person(tmp_path: Path) -> None:
    said = _whole(tmp_path, "e5", FREE, words=("--model", "here/one", *ENOUGH))
    arms = {arm["arm"]: arm for arm in _arms(said)}
    assert arms["one"]["helpers"] == 0
    assert arms["two"]["helpers"] >= 2
    assert arms["four"]["helpers"] >= 4
    # No server of a person says how long a request stood in its line.
    assert arms["one"]["specials"]["line_p95_ms"] is None


def test_the_command_of_the_program_hands_the_question_on(tmp_path: Path) -> None:
    program = str(ROOT / "packages" / "cli" / "src" / "bin.ts")
    command = ["node", program, "eval", "experiment", "e1", "--quick", "--out"]
    words = ("--model", "here/one", *ENOUGH)
    with a_server(gives_up) as played:
        home = a_home(tmp_path, played.url, FREE)
        both = [*command, str(tmp_path / "out"), *words]
        # Without a terminal it is refused with the exit code for a missing yes.
        piped = subprocess.run(
            both, env=env_of(home), input="yes\n", capture_output=True, text=True, cwd=tmp_path
        )
        assert (piped.returncode, piped.stdout, played.calls) == (3, "", 0), piped.stderr
        said = at_a_terminal(both, env_of(home), "ναι")
    assert (said.code, played.calls) == (0, 4), said.told
    text = " ".join(said.out.split())
    assert "verified-live: here/one has answered" in text
    assert "made up" not in text and "played" not in text
