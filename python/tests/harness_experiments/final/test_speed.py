"""The local speed and the prompt size of the final report are read from what their commands wrote
(card M8.4, plan §7.8, §4 rule 3). The speed file holds a machine and a method, and no name of a
person or a computer; a miss is shown as a miss."""

from __future__ import annotations

import getpass
import json
import platform
from pathlib import Path

import pytest
from harness_experiments.final.errors import FinalError
from harness_experiments.final.speed import check_speed, prompt_section, speed_section
from harness_experiments.kernel import ROOT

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


def test_a_miss_is_shown_as_a_miss_and_the_method_is_named() -> None:
    section = speed_section(json.loads(SPEED.read_text(encoding="utf-8")))
    assert "Method: `scripts/bench_local.sh --json`" in section
    assert "| Start of a command that asks nobody | at most 500 ms |" in section
    assert "no, a miss" in section
    assert "the computer was busy" in section
    assert "| Permission check in the kernel | at most 5 ms |" in section


def test_a_speed_file_without_its_machine_is_refused() -> None:
    data = json.loads(SPEED.read_text(encoding="utf-8"))
    del data["machine"]
    with pytest.raises(FinalError) as found:
        check_speed(data)
    assert found.value.code == "ERR_FINAL_SPEED"


def test_prompt_size_is_read_from_the_stored_budget_output() -> None:
    section = prompt_section(PROMPT.read_text(encoding="utf-8"))
    assert section.startswith("Method: estimated.")
    assert "| system prompt and direct tools | 1506 | 2500 | yes |" in section
    assert "| list of skills (8) | 443 | 1500 | yes |" in section
    assert "| system prompt | 480 | unknown | unknown |" in section


def test_a_prompt_line_without_a_count_is_refused(tmp_path: Path) -> None:
    broken = tmp_path / "prompt.txt"
    broken.write_text("tokens, estimated\n  read   no count here\n", encoding="utf-8")
    with pytest.raises(FinalError) as found:
        prompt_section(broken.read_text(encoding="utf-8"))
    assert found.value.code == "ERR_FINAL_PROMPT"
