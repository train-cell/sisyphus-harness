"""`python -m harness_evolve homeostasis`, as the program starts it, on the real kernel (§10.7)."""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from harness_evolve.clock import utc_text
from harness_evolve.homeostasis import HOMEOSTASIS
from harness_evolve.switches import OBSERVE
from tests.harness_evolve.homeostasis.kernel_support import (
    a_kernel_on_a_clock,
    a_run_at_work,
    install,
    install_files,
    ran,
)
from tests.harness_evolve.observe.evolve_support import Task, Work, used
from tests.harness_memory.memory_support import PATIENCE_S, Lab

PYTHON_FOLDER = Path(__file__).resolve().parents[3]
ORGAN = "tokenizer-greek"


@pytest.fixture
def lab() -> Iterator[Lab]:
    with a_kernel_on_a_clock(sealed=True) as (made, _clock):
        install(made, "tokenizer_template", ORGAN)
        yield made


def _run(home: Path, *words: str) -> tuple[int, Any, str]:
    command = [sys.executable, "-m", "harness_evolve", "homeostasis", *words]
    done = subprocess.run(
        [*command, "--app-home", str(home), "--json"],
        cwd=PYTHON_FOLDER,
        capture_output=True,
        text=True,
        check=False,
        timeout=PATIENCE_S,
    )
    return done.returncode, json.loads(done.stdout or "null"), done.stderr


def _records(lab: Lab) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = lab.system.call("ledger.organ_accounts", {"limit": 200})["items"]
    return rows


def test_only_a_review_with_the_switch_on_writes(lab: Lab) -> None:
    for words, is_on in (("accounts", True), ("review", False)):
        Work(lab).switch(HOMEOSTASIS, is_on)
        code, answer, errors = _run(lab.home, words)
        assert (code, errors, answer["switched_on"]) == (0, "", is_on)
        [shown] = answer["accounts"]
        assert (shown["organ_id"], shown["reason"], shown["applied"]) == (ORGAN, "new", False)
        assert _records(lab) == []
    Work(lab).switch(HOMEOSTASIS, True)
    code, answer, _ = _run(lab.home, "review")
    assert (code, answer["accounts"][0]["applied"]) == (0, True)
    assert [row["organ_id"] for row in _records(lab)] == [ORGAN]


def test_a_review_counts_the_work_that_has_just_ended(lab: Lab) -> None:
    """Nobody else looks at the work before M6.5 does it at night. Showing the accounts writes
    nothing, so it does not look."""
    work = Work(lab)
    work.run("Γράψε μια δοκιμή", Task(used=used({ORGAN: 10})))
    work.switch(HOMEOSTASIS, True)

    def uses(command: str) -> int:
        code, answer, errors = _run(lab.home, command)
        assert (code, errors) == (0, "")
        count: int = answer["accounts"][0]["numbers"]["uses"]
        return count

    # The person has not let the harness look at the work yet.
    assert uses("review") == 0
    work.switch(OBSERVE, True)
    assert [uses("accounts"), uses("review"), uses("review")] == [0, 1, 1]


def test_a_person_archives_and_brings_back_a_plugin(lab: Lab) -> None:
    code, away, errors = _run(lab.home, "review", "--archive", ORGAN)
    assert (code, away["before"], away["after"]) == (0, "active", "archived"), errors
    code, back, errors = _run(lab.home, "review", "--restore", ORGAN)
    assert (code, back["before"], back["after"]) == (0, "archived", "active"), errors


def test_each_refusal_has_its_exit_code(lab: Lab) -> None:
    code, _, errors = _run(lab.home, "review", "--archive", "tokenizer-gone")
    assert (code, errors.split(": ")[1]) == (2, "ERR_NOT_FOUND")
    with a_run_at_work(lab, ORGAN):
        code, _, errors = _run(lab.home, "review", "--archive", ORGAN)
    assert (code, errors.split(": ")[1]) == (4, "ERR_IN_USE")
    code, _, errors = _run(lab.home, "sleep")
    assert (code, "invalid choice" in errors) == (2, True)
    with lab.stopped():
        code, _, errors = _run(lab.home, "accounts")
    assert (code, errors.split(": ")[1]) == (6, "ERR_KERNEL_NOT_RUNNING")


def test_some_reviews_at_once_put_a_plugin_away_once(lab: Lab) -> None:
    text = "memory-text"
    install_files(lab, text, "context_policy", {"policy.json": b"{}\n"})
    lab.automatic()
    Work(lab).switch(HOMEOSTASIS, True)
    live = lab.system.call("store.list_artifacts", {"limit": 200})["items"][0]
    weak = {
        "organ_id": text, "organ_kind": "memory_context", "provenance": "human", "state": "stale",
        "state_since_utc": utc_text(datetime.now(UTC) - timedelta(days=40)), "invocations_30d": 0,
        "errors_30d": 0, "avg_prompt_tokens": 0, "avg_wall_ms": 0, "last_used_utc": None,
        "installed_sha256": live["current_sha256"],
    }  # fmt: skip
    lab.system.call("ledger.record_organ", weak)
    for _ in range(5):
        ran(lab, text)
    command = [sys.executable, "-m", "harness_evolve", "homeostasis", "review"]
    beside = [
        subprocess.Popen(
            [*command, "--app-home", str(lab.home)],
            cwd=PYTHON_FOLDER,
            stdout=subprocess.PIPE,
            text=True,
        )
        for _ in range(3)
    ]
    said = [json.loads(one.communicate(timeout=PATIENCE_S)[0]) for one in beside]
    assert [answer["problems"] for answer in said] == [[], [], []]
    steps = [step["after"] for answer in said for step in answer["steps"]]
    assert steps == ["archived"]
    assert {row["organ_id"]: row["state"] for row in _records(lab)}[text] == "archived"


def test_a_greek_purpose_is_shown_as_it_was_written(lab: Lab) -> None:
    purpose = "Κανόνες για τους τόνους των ελληνικών λέξεων, και English ones."
    organ = json.dumps({"organ_id": "x", "purpose": purpose}, ensure_ascii=False)
    install_files(lab, "memory-greek", "context_policy", {"organ.json": organ.encode("utf-8")})
    code, answer, errors = _run(lab.home, "accounts")
    assert (code, answer["accounts"][0]["purpose"]) == (0, purpose), errors
