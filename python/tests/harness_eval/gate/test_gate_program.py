"""The gate as the kernel starts it: a process of its own, one JSON object in and one out. It is the
one of an installation of its own, with the files of this tree, and reads its tasks there. The runs
are made by the real arena."""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_eval.gate.decide import decide
from harness_eval.gate.trial import FILE, PRIVATE, REGRESSION, SEALED
from tests.harness_eval.gate.gate_kit import POLICY
from tests.harness_eval.gate.own_tree import FLAGS, Tree
from tests.harness_eval.gate.runs_kit import Bench, suite_in
from tests.harness_protocol.client_support import REPO_ROOT

OLD_FILES = {"files": {"SKILL.md": "Read the whole file.\n"}, "asks_for": []}
NEW_FILES = {"files": {"SKILL.md": "Διάβασε μόνο ό,τι χρειάζεται.\n"}, "asks_for": ["fs.write"]}


def ask(tree: Tree, request: object) -> dict[str, Any]:
    text = request if isinstance(request, str) else json.dumps(request, ensure_ascii=False)
    done = subprocess.run(
        tree.gate,
        input=text, capture_output=True, text=True, timeout=120, check=True, cwd="/", env={},
    )  # fmt: skip
    assert done.stderr == ""
    said: dict[str, Any] = json.loads(done.stdout)
    # The kernel compares it with the rules that it was built with.
    rules = (tree.root / "policy/promotion.json").read_bytes()
    assert said["policy_sha256"] == hashlib.sha256(rules).hexdigest()
    return said


@pytest.fixture(scope="module")
def tree(tmp_path_factory: pytest.TempPathFactory) -> Tree:
    made = Tree(tmp_path_factory.mktemp("tree"))
    dev, frozen = made.open_suites
    suite_in(dev, REGRESSION, 2)
    suite_in(frozen, "frozen", 1)
    made.freeze()
    return made


@pytest.fixture(scope="module")
def whole(tree: Tree, tmp_path_factory: pytest.TempPathFactory) -> Bench:
    bench = Bench(tmp_path_factory.mktemp("whole"), open_suites=tree.open_suites)
    bench.run(REGRESSION, PRIVATE, SEALED)
    return bench


@pytest.fixture(scope="module")
def request_for(whole: Bench) -> dict[str, Any]:
    facts = whole.facts(looks=whole.looks(PRIVATE, SEALED))
    return {"do": "decide", "folder": str(whole.folder), "facts": facts.to_json()}


def test_the_program_says_what_the_gate_decides(
    tree: Tree, whole: Bench, request_for: dict[str, Any]
) -> None:
    said = ask(tree, request_for)
    assert set(said) == {"policy_sha256", "ok"}
    facts = whole.facts(looks=whole.looks(PRIVATE, SEALED))
    assert said["ok"] == decide(whole.gather(facts), POLICY).to_json()
    assert (said["ok"]["decision"], said["ok"]["candidate_id"]) == ("defer", "cand-1")
    states = {check["check"]: check["state"] for check in said["ok"]["checks"]}
    assert (states["registration"], states["runs"]) == ("passed", "passed")


def test_the_program_reads_the_tasks_of_its_own_installation(request_for: dict[str, Any]) -> None:
    """The very same request at the gate of this checkout, whose open suites are the real ones."""
    here = [sys.executable, *FLAGS, str(REPO_ROOT / "python/harness_eval/alone.py")]
    done = subprocess.run(
        [*here, "harness_eval.gate"],
        input=json.dumps(request_for), capture_output=True, text=True, timeout=120, check=True,
        cwd="/", env={},
    )  # fmt: skip
    [runs] = [one for one in json.loads(done.stdout)["ok"]["checks"] if one["check"] == "runs"]
    assert (runs["state"], runs["code"]) == ("failed", "REJECT_NOT_DECLARED")
    assert "other tasks lie there" in runs["text"]


@pytest.mark.parametrize(("letter", "minus", "plus"), [("A", "Διάβασε", "Read"),
                                                       ("B", "Read", "Διάβασε")])  # fmt: skip
def test_the_question_hides_which_version_is_new(
    tree: Tree, request_for: dict[str, Any], letter: str, minus: str, plus: str
) -> None:
    sides = {"new_is": letter, "old": OLD_FILES, "new": NEW_FILES}
    goal = ask(tree, request_for | {"do": "question"} | sides)["ok"]["goal"]
    lines = goal.splitlines()
    assert [line for line in lines if line.startswith(f"-{minus}")]
    assert [line for line in lines if line.startswith(f"+{plus}")]
    asks = {one: lines[lines.index(f"Version {one}:") + 1] for one in ("A", "B")}
    other = "B" if letter == "A" else "A"
    assert ("`fs.write`" in asks[letter], "nothing" in asks[other]) == (True, True)
    # Numbers only from tasks that everybody may see, and no word that tells the versions apart.
    for word in ("candidate", "baseline", "new version", "old version", "private", "sealed"):
        assert word not in goal


def test_a_file_that_is_no_text_goes_to_a_person(tree: Tree, request_for: dict[str, Any]) -> None:
    sides = {"new_is": "A", "old": OLD_FILES, "new": {"files": {"a.bin": None}, "asks_for": []}}
    said = ask(tree, request_for | {"do": "question"} | sides)
    assert (said["error"], "ok" in said) == ("ERR_CRITIC_NEEDS_OWNER", False)


def test_a_change_that_nobody_can_read_through_goes_to_a_person(
    tree: Tree, request_for: dict[str, Any]
) -> None:
    files = {"files": {"SKILL.md": "word " * POLICY.critic.most_letters}, "asks_for": []}
    sides = {"new_is": "B", "old": OLD_FILES, "new": files}
    assert ask(tree, request_for | {"do": "question"} | sides)["error"] == "ERR_CRITIC_NEEDS_OWNER"


def test_a_wrong_request_is_an_error_and_never_a_decision(
    tree: Tree, request_for: dict[str, Any], tmp_path: Path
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
        said = ask(tree, wrong)
        assert (said.get("error"), "ok" in said) == ("ERR_GATE_REQUEST", False), wrong


def test_a_fault_of_the_gate_itself_is_named_by_its_kind_and_place_and_never_by_its_words(
    tree: Tree,
) -> None:
    """The kernel throws away what a program says on stderr, so a fault that nobody expected has to
    say in the answer where it was. Its words could hold a task or a solution."""
    said = ask(tree, '{"do": "SECRET-OF-A-TASK", "facts": ' + "[" * 200_000)
    assert (said["error"], "ok" in said) == ("ERR_GATE_FAULT", False)
    kind, place = said["detail"].split(", ")
    file, line = place.split(":")
    assert (kind, file) == ("RecursionError", "__main__.py")
    assert int(line) > 0


def test_a_name_that_no_text_can_hold_does_not_silence_the_gate(
    tree: Tree, whole: Bench, request_for: dict[str, Any], tmp_path: Path
) -> None:
    """Half a sign can stand in the JSON of a file, and nobody can write it down. The answer goes
    out with a mark in its place, because a gate that says nothing leaves no trace of the reason."""
    folder = tmp_path / "trial"
    shutil.copytree(whole.folder, folder)
    text = (folder / FILE).read_text(encoding="utf-8")
    assert text.count('"family":') > 1
    for half in ("\\ud800", "\\udc80"):
        (folder / FILE).write_text(text.replace('"family":', f'"{half}":', 1), encoding="utf-8")
        said = ask(tree, request_for | {"folder": str(folder)})
        assert (said["error"], "ok" in said) == ("ERR_TRIAL", False)
        assert f"<U+{half[2:].upper()}>" in said["detail"]
