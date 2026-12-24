"""The gate as the kernel starts it: a process of its own, one JSON object in and one out. The runs
that it reads are made by the real arena."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_eval.gate.decide import decide
from harness_eval.gate.evidence import gather
from harness_eval.gate.policy import PLACE
from harness_eval.gate.trial import PRIVATE, REGRESSION, SEALED
from tests.harness_eval.gate.gate_kit import POLICY
from tests.harness_eval.gate.runs_kit import Bench, look_at

# The flags with which the kernel starts it (crates/harness-kernel/src/own_program.rs).
START = [sys.executable, "-I", "-B", "-X", "pycache_prefix=/dev/null", "-X", "utf8"]
OLD_FILES = {"files": {"SKILL.md": "Read the whole file.\n"}, "asks_for": []}
NEW_FILES = {"files": {"SKILL.md": "Διάβασε μόνο ό,τι χρειάζεται.\n"}, "asks_for": ["fs.write"]}


def ask(request: object) -> dict[str, Any]:
    text = request if isinstance(request, str) else json.dumps(request, ensure_ascii=False)
    done = subprocess.run(
        [*START, "-m", "harness_eval.gate"],
        input=text, capture_output=True, text=True, timeout=120, check=True, cwd="/", env={},
    )  # fmt: skip
    assert done.stderr == ""
    said: dict[str, Any] = json.loads(done.stdout)
    # The kernel compares it with the rules that it was built with.
    assert said["policy_sha256"] == hashlib.sha256(PLACE.read_bytes()).hexdigest()
    return said


@pytest.fixture(scope="module")
def whole(tmp_path_factory: pytest.TempPathFactory) -> Bench:
    bench = Bench(tmp_path_factory.mktemp("whole"))
    bench.run(REGRESSION, PRIVATE, SEALED)
    return bench


@pytest.fixture(scope="module")
def request_for(whole: Bench) -> dict[str, Any]:
    facts = whole.facts(looks=look_at(whole.trial, PRIVATE, SEALED))
    return {"do": "decide", "folder": str(whole.folder), "facts": facts.to_json()}


def test_the_program_says_what_the_gate_decides(whole: Bench, request_for: dict[str, Any]) -> None:
    said = ask(request_for)
    assert set(said) == {"policy_sha256", "ok"}
    facts = whole.facts(looks=look_at(whole.trial, PRIVATE, SEALED))
    assert said["ok"] == decide(gather(facts, whole.folder), POLICY).to_json()
    assert (said["ok"]["decision"], said["ok"]["candidate_id"]) == ("defer", "cand-1")


@pytest.mark.parametrize(("letter", "minus", "plus"), [("A", "Διάβασε", "Read"),
                                                       ("B", "Read", "Διάβασε")])  # fmt: skip
def test_the_question_hides_which_version_is_new(
    request_for: dict[str, Any], letter: str, minus: str, plus: str
) -> None:
    sides = {"new_is": letter, "old": OLD_FILES, "new": NEW_FILES}
    goal = ask(request_for | {"do": "question"} | sides)["ok"]["goal"]
    lines = goal.splitlines()
    assert [line for line in lines if line.startswith(f"-{minus}")]
    assert [line for line in lines if line.startswith(f"+{plus}")]
    asks = {one: lines[lines.index(f"Version {one}:") + 1] for one in ("A", "B")}
    other = "B" if letter == "A" else "A"
    assert ("`fs.write`" in asks[letter], "nothing" in asks[other]) == (True, True)
    # Numbers only from tasks that everybody may see, and no word that tells the versions apart.
    for word in ("candidate", "baseline", "new version", "old version", "private", "sealed"):
        assert word not in goal


def test_a_file_that_is_no_text_goes_to_a_person(request_for: dict[str, Any]) -> None:
    sides = {"new_is": "A", "old": OLD_FILES, "new": {"files": {"a.bin": None}, "asks_for": []}}
    said = ask(request_for | {"do": "question"} | sides)
    assert (said["error"], "ok" in said) == ("ERR_CRITIC_NEEDS_OWNER", False)


def test_a_change_that_nobody_can_read_through_goes_to_a_person(
    request_for: dict[str, Any],
) -> None:
    files = {"files": {"SKILL.md": "word " * POLICY.critic.most_letters}, "asks_for": []}
    sides = {"new_is": "B", "old": OLD_FILES, "new": files}
    assert ask(request_for | {"do": "question"} | sides)["error"] == "ERR_CRITIC_NEEDS_OWNER"


def test_a_wrong_request_is_an_error_and_never_a_decision(
    request_for: dict[str, Any], tmp_path: Path
) -> None:
    facts = request_for["facts"]
    cut = json.dumps(request_for)[:-20]
    for wrong in (
        "", "null", "[]", "{}", cut,
        request_for | {"do": "accept"},
        request_for | {"do": None},
        request_for | {"folder": "trial"},
        request_for | {"folder": str(tmp_path / "nowhere")},
        request_for | {"facts": None},
        request_for | {"facts": facts | {"verdict": "accept"}},
        request_for | {"facts": facts | {"is_whole": 1}},
        request_for | {"facts": {name: facts[name] for name in facts if name != "ring0"}},
        request_for | {"do": "question"},
        request_for | {"do": "question", "new_is": "C", "old": OLD_FILES, "new": NEW_FILES},
    ):  # fmt: skip
        said = ask(wrong)
        assert (said.get("error"), "ok" in said) == ("ERR_GATE_REQUEST", False), wrong
