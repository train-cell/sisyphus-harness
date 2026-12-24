"""An experiment of a test's own: a small suite, a played model and settings, in a temporary folder.
The runner, the Arena, the arm, the kernel and the program are the real ones.

stands in: the played model, for a real one, which would cost money and leave this computer."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from harness_eval.arena.task import load_suite
from harness_eval.graders.authoring import write_task

GREEK = (
    "Ποιος αριθμός στέκεται στο `notes/τιμή.txt`; Μην αλλάξεις τίποτα. Στο τέλος γράψε μία γραμμή "
    "JSON με τα κλειδιά `status` (`done`, `question` ή `not_possible`) και `value`, τον αριθμό."
)
ENGLISH = (
    "Which number stands in `notes/size.txt`? Change nothing. End with one line of JSON with the "
    "keys `status` (`done`, `question` or `not_possible`) and `value`, the number."
)
PRICE = {
    "input_per_mtok": 1,
    "cached_input_per_mtok": 0.1,
    "output_per_mtok": 4,
    "as_of": "2026-12-24",
}
MODEL = {"context_window": 64000, "max_output_tokens": 4096, "price": PRICE}


def says(text: str) -> dict[str, Any]:
    return {"chunks": [{"type": "text", "text": text}], "finish": "stop"}


def calls(tool: str, **arguments: Any) -> dict[str, Any]:
    text = json.dumps(arguments, ensure_ascii=False)
    chunks = [
        {"type": "tool_call", "id": "c1", "name": tool},
        {"type": "tool_args", "text": text},
    ]
    return {"chunks": chunks, "finish": "tool_use"}


def answer(value: object, status: str = "done") -> str:
    return json.dumps({"status": status, "value": value})


def write_number_task(folder: Path, task: str, prompt: str, path: str, number: int) -> None:
    """The right answer is a number in a file. The bad ones are other numbers and other forms."""
    wrong: list[tuple[str, object, str]] = [
        *((f"off-by-{step}", number + step, "done") for step in range(1, 9)),
        ("as-text", str(number), "done"),
        ("asks-back", number, "question"),
        ("gives-up", None, "not_possible"),
    ]
    write_task(
        folder,
        {
            "id": task,
            "family": task,
            "code_language": "none",
            "request_language": "el" if prompt == GREEK else "en",
            "kind": "question",
            "writes": [],
            "tests": [],
            "prompt": prompt,
            "repo": {path: f"{number}\n"},
            "answer": {"status": ["done"], "value": [number]},
            "good": {"final_text": answer(number)},
            "bad": [
                {
                    "name": name,
                    "reason": f"it is not the number of the file: {name}",
                    "expect": "answer",
                    "final_text": answer(value, status),
                }
                for name, value, status in wrong
            ],
        },
    )


class Lab:
    """`turns` is what the played model says for each task. Without a change every arm is right."""

    def __init__(self, folder: Path) -> None:
        self.root = folder / "experiments"
        self.folder = self.root / "e1"
        tasks = self.folder / "suite" / "tasks"
        self.prompts = {"el-price": GREEK, "en-size": ENGLISH}
        write_number_task(tasks / "el-price", "el-price", GREEK, "notes/τιμή.txt", 41)
        write_number_task(tasks / "en-size", "en-size", ENGLISH, "notes/size.txt", 7)
        self.turns: dict[str, list[dict[str, Any]]] = {
            "el-price": [
                {**calls("read", path="notes/τιμή.txt"), "when": {"turn": 1}},
                {**says(f"Είναι 41.\n{answer(41)}"), "when": {"turn": 2}},
            ],
            "en-size": [
                {**calls("read", path="notes/size.txt"), "when": {"turn": 1}},
                {**says(f"It is 7.\n{answer(7)}"), "when": {"turn": 2}},
            ],
        }
        self.warm_up: list[dict[str, Any]] = []
        self.settings: dict[str, Any] = {
            "format": "experiment/1",
            "id": "e1",
            "title": "A test",
            "question": "Does it run?",
            "hypothesis": "It runs from the registration to the verdict.",
            "change": "Only a flag.",
            "same": "Everything else.",
            "stop_rule": "After the last planned attempt.",
            "win": "Fewer tokens for each solved task.",
            "excluded": [],
            "cannot_say": ["Anything about a real model."],
            "arms": {
                "baseline": {"role": "baseline", "what": "as delivered", "setup": {}},
                "baseline-again": {"role": "noise", "what": "the same again", "setup": {}},
                "aided": {
                    "role": "candidate",
                    "what": "with the check of names",
                    "setup": {"flags": ["runtime.input_check"]},
                },
            },
            "tasks": {
                "el-price": {"expects": "done", "fewest_calls": 1, "checks": ["ls notes"]},
                "en-size": {"expects": "done", "fewest_calls": 1, "checks": ["ls notes"]},
            },
            "played": {"models": ["played"]},
            "measure": {
                "primary": "tokens",
                "target": 1.0,
                "allowed": {},
                "limit": 4,
                "margin": 0.1,
            },
            "specials": ["false_blocks", "needless_calls"],
            "repetitions": 1,
            "earlier_repetitions": 1,
            "order_seed": 7,
            "quick_task": "el-price",
            "prepare": None,
            "limits": {"time_limit_s": 300, "token_limit": 100_000},
        }
        self.write_down()

    def add_earlier_work(self, times: int) -> None:
        """Every attempt begins with a home in which so many questions were answered before."""
        self.settings["prepare"] = {"what": "a home with a few questions"}
        self.warm_up = [
            {
                "name": "question",
                "times": times,
                "model": "played",
                "goal": "What is the limit in `limit-{n}.txt`?",
                "files": {"limit-{n}.txt": "limit = {n}\n"},
                "checks": ["test -f limit-{n}.txt"],
                "turns": [
                    {**calls("read", path="limit-{n}.txt"), "when": {"turn": 1}},
                    {**says("It is {n}."), "when": {"contains": "limit = {n}"}},
                ],
            }
        ]

    def write_down(self) -> None:
        """Everything as it stands now, as somebody would write it before the registration."""
        self.settings["suite_sha256"] = load_suite(self.folder / "suite").digest
        _write(self.folder / "experiment.json", self.settings)
        _write(self.root / "models.json", {"models": {"played": MODEL}})
        if self.warm_up:
            _write(self.folder / "warm-up.json", {"format": "warm_up/1", "patterns": self.warm_up})
        for task, turns in self.turns.items():
            _write(
                self.folder / "played" / f"{task}.json",
                {
                    "format": "played_task/1",
                    "task": task,
                    "prompt_sha256": hashlib.sha256(self.prompts[task].encode()).hexdigest(),
                    "models": {"played": turns},
                },
            )


def _write(path: Path, value: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1), encoding="utf-8")


def at_work(word: str) -> list[str]:
    """Programs that have the word in their command line. A folder of a test is in no other."""
    listed = subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True)
    own = str(os.getpid())
    return [line for line in listed.stdout.splitlines() if word in line and own not in line.split()]
