"""Verdicts from real attempts alone: 540 of them, so it takes about half an hour and is no test of
every day. `test_result.py` shows the same with made-up numbers in a second.

    python -m tests.harness_experiments.real_verdicts FOLDER

Three experiments with one candidate each. The first asks for the time, and its candidate changes
nothing: what it gains is noise. The second has a candidate that is cheap and wrong. In the third
the candidate is told what is missing and needs half of the tokens. That can only win with enough
tasks: 42 of them, 3 times, are 126 pairs, and the claim needs 125. With 32 tasks, 4 times, and
three candidates in one experiment it stayed undecided: the judge corrects for each candidate.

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

    def candidate(self, name: str, flag: str) -> None:
        arms = self.settings["arms"]
        del arms["aided"]
        arms[name] = {"role": "candidate", "what": name, "setup": {"flags": [flag]}}
        self.write_down()


def unchanged(folder: Path) -> Result:
    lab = Wide(folder, 6, 3)
    lab.settings["measure"]["primary"] = "time"
    lab.candidate("unchanged", "router.recipes")
    return _run(lab, folder)


def wrong(folder: Path) -> Result:
    lab = Wide(folder, 6, 3)
    lab.candidate("wrong", "tools.deferral")
    return _run(lab, folder)


def aided(folder: Path) -> Result:
    lab = Wide(folder, 42, 3)
    lab.candidate("aided", "runtime.input_check")
    return _run(lab, folder)


def _run(lab: Lab, folder: Path) -> Result:
    def tell(text: str) -> None:
        print(text, file=sys.stderr, flush=True)

    return run_experiment(load_experiment(lab.root, "e1"), Bench(folder / "out" / "e1", tell))


def main(folder: Path) -> None:
    found: dict[str, Any] = {}
    for make in (unchanged, wrong, aided):
        done = make(folder / make.__name__)
        (candidate,) = done.role("candidate")
        solved = sum(item.outcome == "solved" for item in done.of(candidate))
        found[candidate], reasons = done.verdict(candidate)
        print(f"{candidate}: {found[candidate]}. Solved {solved} of {len(done.of(candidate))}")
        print("".join(f"  - {reason}\n" for reason in reasons), flush=True)
    assert found == {"unchanged": "undecided", "wrong": "no win", "aided": "win"}, found


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
