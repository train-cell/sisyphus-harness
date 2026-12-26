"""The local speed and the prompt size of the final report are read from what their commands wrote
(card M8.4, plan §7.8, §4 rule 3). The speed file holds a machine and a method, and no name of a
person or a computer; a miss is shown as a miss."""

from __future__ import annotations

import getpass
import json
import platform
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_experiments.final.build import PAGE, without_mark
from harness_experiments.final.errors import FinalError
from harness_experiments.final.speed import check_speed, prompt_section, speed_section, speed_state
from harness_experiments.kernel import ROOT
from tests.harness_experiments.final.reading import section

SPEED = ROOT / "evals/experiments/final/speed.json"
PROMPT = ROOT / "evals/experiments/final/prompt-size.txt"


def test_the_stored_speed_result_has_machine_and_method_and_no_name() -> None:
    text = SPEED.read_text(encoding="utf-8")
    data = json.loads(text)
    check_speed(data)
    machine = data["machine"]
    assert machine["processor"] and machine["cores"] > 0 and machine["memory_gb"] > 0
    assert machine["system"] and machine["node"] and isinstance(machine["load_before"], float)
    user = getpass.getuser()
    host = platform.node()
    assert user not in text, "the speed file names the user"
    assert not host or host not in text, "the speed file names the computer"
    assert "/Users/" not in text


def _speed(load: float) -> dict[str, Any]:
    """The stored speeds, as if this had been the load of the computer."""
    value: dict[str, Any] = json.loads(SPEED.read_text(encoding="utf-8"))
    value["machine"]["load_before"] = load
    return value


def test_a_miss_is_shown_as_a_miss_and_the_method_is_named() -> None:
    text = speed_section(_speed(1.0))
    assert "Method: `scripts/bench_local.sh --json`" in text
    assert "| Start of a command that asks nobody | at most 500 ms |" in text
    assert "| Permission check in the kernel | at most 5 ms |" in text
    # The first table of the page says it too, so that nobody has to look for a miss.
    missed = text.count("**no, a miss**")
    assert missed and speed_state(_speed(1.0)).endswith(f"{missed} of 5 parts miss their budget")
    for line in _speed(1.0)["lines"]:
        cells = next(row for row in text.splitlines() if row.startswith(f"| {line['name']} |"))
        assert cells.endswith("| yes |" if line["held"] else "| **no, a miss** |")


def test_a_busy_computer_is_named_from_half_of_its_cores() -> None:
    cores = _speed(0)["machine"]["cores"]
    assert "The computer was busy" in speed_section(_speed(cores / 2))
    assert speed_state(_speed(cores / 2)).startswith("measured on a busy computer")
    assert "busy" not in speed_section(_speed(cores / 2 - 0.1))


def test_new_speeds_and_one_command_give_a_page_that_is_right(tree: Path) -> None:
    """Before a release the owner measures again on a quiet computer. One command makes the page,
    and the sentence about the busy computer goes by itself."""
    value = _speed(0.4)
    value["lines"][0].update(p50=212.25, p95=246.5, held=True)
    place = tree / SPEED.relative_to(ROOT)
    place.write_text(json.dumps(value), encoding="utf-8")

    def run(*words: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, "-m", "harness_experiments.final", *words, "--root", str(tree)],
            capture_output=True, text=True, check=False, cwd=ROOT,
        )  # fmt: skip

    assert run("build").returncode == 0
    page = (tree / PAGE).read_text(encoding="utf-8")
    text = section(page, "Speed of the harness itself")
    assert f"| {value['lines'][0]['name']} | at most 500 ms | 212.2 ms | 246.5 ms | yes |" in text
    assert "busy" not in text
    assert run("check").returncode == 0
    # And only the speeds are others than on the page of the repository, with their digest.
    old = without_mark((ROOT / PAGE).read_text(encoding="utf-8")).splitlines()
    new = without_mark(page).splitlines()
    changed = [line for line, before in zip(new, old, strict=True) if line != before]
    known = ("| Speed of the harness |", "| `evals/experiments/final/speed.json` |")
    assert changed and all(line in text or line.startswith(known) for line in changed)


def test_a_speed_file_without_its_machine_is_refused() -> None:
    data = json.loads(SPEED.read_text(encoding="utf-8"))
    del data["machine"]
    with pytest.raises(FinalError) as found:
        check_speed(data)
    assert found.value.code == "ERR_FINAL_SPEED"


def test_prompt_size_is_read_from_the_stored_budget_output() -> None:
    stored = PROMPT.read_text(encoding="utf-8")
    text = prompt_section(stored)
    assert text.startswith("The tokens are estimated.")
    sums = re.findall(r"^(\S.*?)\s+(\d+) of (\d+)$", stored, flags=re.MULTILINE)
    assert [name for name, _, _ in sums] == [
        "system prompt and direct tools",
        "list of tools on the shelf",
        "list of skills (8)",
    ]
    for name, count, limit in sums:
        assert (
            f"| {name} | {count} | {limit} | {'yes' if int(count) <= int(limit) else '**no**'} |"
            in text
        )
    parts = [int(count) for count in re.findall(r"^  \S.*?\s(\d+)$", stored, flags=re.MULTILINE)]
    assert sum(parts) == int(sums[0][1]), "the first sum is that of the lines above it"


def test_a_prompt_that_is_too_long_is_shown_so() -> None:
    text = prompt_section(
        "tokens, estimated\n  read  9\nsystem prompt and direct tools  2501 of 2500\n"
    )
    assert "| system prompt and direct tools | 2501 | 2500 | **no** |" in text


def test_a_prompt_line_without_a_count_is_refused(tmp_path: Path) -> None:
    broken = tmp_path / "prompt.txt"
    broken.write_text("tokens, estimated\n  read   no count here\n", encoding="utf-8")
    with pytest.raises(FinalError) as found:
        prompt_section(broken.read_text(encoding="utf-8"))
    assert found.value.code == "ERR_FINAL_PROMPT"
