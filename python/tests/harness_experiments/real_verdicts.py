"""Verdicts from real attempts alone: 672 of them, so it takes about 40 minutes and is no test of
every day. `test_result.py` shows the same with made-up numbers in a second.

    python -m tests.harness_experiments.real_verdicts FOLDER

First an experiment about time, in which the candidate changes nothing: what it gains is noise. Then
32 tasks in 32 families, 4 times with each arm: one candidate is told what is missing and needs
fewer answers, one changes nothing, and one is cheap and wrong.

stands in: the played model, for a real one, which would cost money and leave this computer."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from harness_eval.arena.cleanup import remove_tree
from harness_experiments.result import Result
from harness_experiments.run import Bench, run_experiment
from harness_experiments.settings import load_experiment
from tests.harness_experiments.lab import Lab, answer, calls, says, write_number_task

FAMILIES, TIMES = 32, 4
# What only the arm that is told about names sees, and what only the one without the catalog sees.
TOLD, SEARCHES = "Input check of the names", "[offered] tool_search\n"


class Wide(Lab):
    """Every task asks for the number in a file that is not where the task says."""

    def __init__(self, folder: Path, families: int, repetitions: int) -> None:
        super().__init__(folder)
        tasks = self.folder / "suite" / "tasks"
        remove_tree(tasks)
        self.prompts, self.turns = {}, {}
        for number in range(1, families + 1):
            name, place = f"size-{number:02}", f"notes/size-{number:02}.txt"
            self.prompts[name] = (
                f"Which number stands in `old/{name}.txt`? The file may lie in another folder now. "
                "Change nothing. End with one line of JSON with the keys `status` (`done`, "
                "`question` or `not_possible`) and `value`, the number."
            )
            write_number_task(tasks / name, name, self.prompts[name], place, number + 40)
            right = says(f"It is {number + 40}.\n{answer(number + 40)}")
            self.turns[name] = [
                {**says(f"It is 1.\n{answer(1)}"), "when": {"turn": 1, "contains": SEARCHES}},
                {**calls("read", path=place), "when": {"turn": 1, "contains": TOLD}},
                {**calls("read", path=f"old/{name}.txt"), "when": {"turn": 1}},
                # It has read the number already. The others were told that the file is missing.
                {**right, "when": {"turn": 2, "contains": f"{number + 40}"}},
                {**calls("bash", command=f"find . -name {name}.txt"), "when": {"turn": 2}},
                {**calls("read", path=place), "when": {"turn": 3}},
                {**right, "when": {"turn": 4}},
            ]
        self.settings |= {
            "tasks": {
                name: {"expects": "done", "fewest_calls": 1, "checks": ["ls notes"]}
                for name in self.prompts
            },
            "repetitions": repetitions,
            "quick_task": "size-01",
        }

    def candidates(self, **flags: list[str]) -> None:
        arms = self.settings["arms"]
        del arms["aided"]
        for name, setup in flags.items():
            arms[name] = {"role": "candidate", "what": name, "setup": {"flags": setup}}
        self.write()


def by_tokens(folder: Path) -> Result:
    lab = Wide(folder, FAMILIES, TIMES)
    lab.candidates(
        aided=["runtime.input_check"],
        unchanged=["router.recipes"],
        wrong=["tools.deferral"],
    )
    return _run(lab, folder)


def by_time(folder: Path) -> Result:
    lab = Wide(folder, 6, 3)
    lab.settings["measure"]["primary"] = "time"
    lab.candidates(unchanged=["router.recipes"])
    return _run(lab, folder)


def _run(lab: Lab, folder: Path) -> Result:
    def tell(text: str) -> None:
        print(text, file=sys.stderr, flush=True)

    return run_experiment(load_experiment(lab.root, "e1"), Bench(folder / "out" / "e1", tell))


def main(folder: Path) -> None:
    found: dict[str, Any] = {}
    for name, make in (("time", by_time), ("tokens", by_tokens)):
        done = make(folder / name)
        for candidate in done.role("candidate"):
            solved = sum(item.outcome == "solved" for item in done.of(candidate))
            word, reasons = done.verdict(candidate)
            found[f"{name}, {candidate}"] = word
            print(f"{name}, {candidate}: {word}. Solved {solved} of {len(done.of(candidate))}")
            print("".join(f"  - {reason}\n" for reason in reasons), flush=True)
    assert found == {
        "time, unchanged": "undecided",
        "tokens, aided": "win",
        "tokens, unchanged": "undecided",
        "tokens, wrong": "no win",
    }, found


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
