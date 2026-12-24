"""`python -m harness_evolve homeostasis`, as a person starts it, on the real kernel (§10.7)."""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from harness_evolve.homeostasis import HOMEOSTASIS
from tests.harness_evolve.homeostasis.kernel_support import (
    a_kernel_on_a_clock,
    install,
    install_files,
)
from tests.harness_evolve.observe.evolve_support import Work
from tests.harness_memory.memory_support import Lab

PYTHON_FOLDER = Path(__file__).resolve().parents[3]
ORGAN = "tokenizer-greek"


@pytest.fixture
def desk() -> Iterator[Lab]:
    with a_kernel_on_a_clock() as (lab, _clock):
        yield lab


def _run(lab: Lab, *words: str) -> tuple[int, dict[str, Any], str]:
    command = [
        sys.executable,
        "-m",
        "harness_evolve",
        "homeostasis",
        *words,
        "--app-home",
        str(lab.home),
        "--json",
    ]
    done = subprocess.run(
        command, cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=120
    )
    answer: dict[str, Any] = json.loads(done.stdout) if done.stdout.strip() else {}
    return done.returncode, answer, done.stderr


def _kill_switch(lab: Lab, evolution: bool) -> None:
    lab.owner.call(
        "guards.set_killswitch", {"evolution_enabled": evolution, "growth_enabled": False}
    )


def test_accounts_shows_each_plugin_and_writes_nothing(desk: Lab) -> None:
    Work(desk).switch(HOMEOSTASIS, True)
    install(desk, "tokenizer_template", ORGAN)
    code, answer, stderr = _run(desk, "accounts")
    assert code == 0, stderr
    assert answer["switched_on"] is True
    [shown] = answer["accounts"]
    assert shown["organ_id"] == ORGAN
    assert shown["action"] == "keep"
    assert shown["applied"] is False
    assert desk.system.call("ledger.organ_accounts", {"limit": 200})["items"] == []


def test_review_with_the_switch_off_changes_nothing(desk: Lab) -> None:
    Work(desk).switch(HOMEOSTASIS, False)
    install(desk, "tokenizer_template", ORGAN)
    code, answer, stderr = _run(desk, "review")
    assert code == 0, stderr
    assert answer["switched_on"] is False
    assert answer["steps"] == []
    assert all(row["applied"] is False for row in answer["accounts"])
    assert desk.system.call("ledger.organ_accounts", {"limit": 200})["items"] == []


def test_a_person_archives_and_brings_back_a_plugin(desk: Lab) -> None:
    Work(desk).switch(HOMEOSTASIS, True)
    install(desk, "tokenizer_template", ORGAN)
    _kill_switch(desk, True)
    code, archived, stderr = _run(desk, "review", "--archive", ORGAN)
    assert code == 0, stderr
    assert (archived["before"], archived["after"]) == ("active", "archived")
    code, back, stderr = _run(desk, "review", "--restore", ORGAN)
    assert code == 0, stderr
    assert back["after"] == "active"


def test_the_kill_switch_refuses_an_archive_with_a_reason(desk: Lab) -> None:
    Work(desk).switch(HOMEOSTASIS, True)
    install(desk, "tokenizer_template", ORGAN)
    _kill_switch(desk, False)
    code, _, stderr = _run(desk, "review", "--archive", ORGAN)
    assert code == 1
    assert "ERR_KILL_SWITCH" in stderr


def test_a_command_that_is_not_understood_is_refused(desk: Lab) -> None:
    done = subprocess.run(
        [
            sys.executable,
            "-m",
            "harness_evolve",
            "homeostasis",
            "sleep",
            "--app-home",
            str(desk.home),
        ],
        cwd=PYTHON_FOLDER,
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )
    assert done.returncode == 2
    assert "invalid choice" in done.stderr


def test_the_account_shows_a_greek_purpose_as_written(desk: Lab) -> None:
    Work(desk).switch(HOMEOSTASIS, True)
    purpose = "Κανόνες για τους τόνους των ελληνικών λέξεων."
    install_files(
        desk,
        "memory-greek",
        "context_policy",
        {"organ.json": json.dumps({"organ_id": "x", "purpose": purpose}).encode("utf-8")},
    )
    code, answer, stderr = _run(desk, "accounts")
    assert code == 0, stderr
    [shown] = answer["accounts"]
    assert shown["purpose"] == purpose
