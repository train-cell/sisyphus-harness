"""Only a proven run that the person has read teaches anything, and nothing private leaves it."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_memory.distill import CommandAuthor, KernelPurse, approval_digest, draft_of_run
from harness_memory.distill.__main__ import main
from harness_memory.distill.author import Request
from harness_memory.distill.clean import private_in
from harness_memory.distill.lesson import read_lesson
from harness_memory.distill.purse import LimitPurse, Need
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Json
from harness_protocol.client import KernelError
from tests.harness_memory.distill_support import SOMEBODYS_HOME, a_lesson, approved, lesson_json

PASSED = {"check_id": "c1", "outcome": "passed", "detail": "", "evidence": "evidence://ab"}


def code_of(lesson: Json, **more: Any) -> str:
    with pytest.raises(MemoryFailure) as caught:
        read_lesson(lesson, **more)
    return caught.value.code


@pytest.mark.parametrize(
    "checks",
    [
        [],
        [{**PASSED, "outcome": "failed"}],
        [PASSED, {**PASSED, "check_id": "c2", "outcome": "skipped"}],
        [PASSED, {**PASSED, "check_id": "c2", "outcome": "missing"}],
        # The model says that it passed, and nothing shows it.
        [{name: value for name, value in PASSED.items() if name != "evidence"}],
    ],
)
def test_a_run_without_proof_teaches_nothing(checks: list[Json]) -> None:
    assert code_of(approved(checks=checks)) == "ERR_LESSON_UNPROVEN"


def test_the_person_says_yes_to_this_very_text() -> None:
    assert code_of(lesson_json()) == "ERR_LESSON_NOT_APPROVED"
    changed = approved() | {"goal": "Κάτι άλλο"}
    assert code_of(changed) == "ERR_LESSON_NOT_APPROVED"
    good = read_lesson(approved())
    assert good.sha256 == approval_digest(lesson_json())


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        (f"see {SOMEBODYS_HOME}/notes", "a home folder"),
        ("\\".join(("C:", "Users", "nobody", "x")), "a home folder"),
        ("mail someone@example.org", "a mail address"),
        ("api_key = 'abcdefgh12'", "a secret with its name"),
        ("κωδικός: μυστικό-123", "a secret with its name"),
        (" ".join(("+30", "210", "555", "0100")), "a phone number"),
        ("session://sess-1/2/e#1-2", "a conversation"),
        ("ρώτησα την ΠΗΝΕΛΟΠΗ", "a word that is private to the person"),
    ],
)
def test_what_is_private_is_named_by_its_kind_and_not_shown(text: str, kind: str) -> None:
    steps = [{"did": "read", "saw": text}]
    with pytest.raises(MemoryFailure) as caught:
        read_lesson(approved(steps=steps), private_words=["Πηνελόπη", "ab"])
    assert caught.value.code == "ERR_LESSON_PRIVATE"
    assert caught.value.message == f"the lesson has {kind} in it"


def test_ordinary_work_is_not_called_private() -> None:
    for text in (
        "tests/users/home.py", "git@", "version 1.2.3", "password: {password}", "token = 5",
        "def total(xs):\n    return sum(xs)", "https://example.org/a?b=c", "2026-12-23 10:00:00",
    ):  # fmt: skip
        assert private_in(text, ["Άννα"]) == [], text
    assert private_in({"a": ["Άννας"], "β": None}, ["Άννα"]) == []


def test_what_is_no_lesson_is_refused() -> None:
    for wrong in (
        {}, approved(goal=" "), approved(steps=[{"did": "x"}]), approved(written="x"),
        approved(note="x"), approved(checks=[{}]), approved(task_id=""),
    ):  # fmt: skip
        assert code_of(wrong) == "ERR_LESSON", wrong


# From a run in the kernel


class Recorded:
    """The kernel with one finished run, as the runtime writes it (`packages/runtime`)."""

    def __init__(self, state: str = "succeeded") -> None:
        arguments = {"path": "a.py", "text": "x = 1\ny = 2\n"}
        call = {"type": "toolCall", "id": "k1", "name": "write", "arguments": arguments}
        said = [
            {"role": "assistant", "content": [{"type": "text", "text": "Γράφω."}, call]},
            {"role": "toolResult", "content": [{"type": "text", "text": "ok, 2 γραμμές"}]},
            {"role": "assistant", "content": [{"type": "text", "text": "Έτοιμο."}]},
        ]
        self.blobs = [json.dumps(message, ensure_ascii=False).encode() for message in said]
        handles = [f"evidence://{index}" for index in range(3)]
        steps: list[tuple[str, Json]] = [
            ("status", {"phase": "input", "turn": 1}),
            ("status", {"phase": "answer", "turn": 1, "message": [handles[0]]}),
            ("tool_start", {"call_id": "k1", "tool": "write", "summary": "a.py"}),
            (
                "tool_result",
                {"call_id": "k1", "tool": "write", "ok": True, "message": [handles[1]]},
            ),
            ("status", {"phase": "answer", "turn": 2, "message": [handles[2]]}),
            ("done", {}),
        ]
        self.events = [
            {"event_type": kind, "payload": payload, "run_seq": number}
            for number, (kind, payload) in enumerate(steps, 1)
        ]
        self.state = state

    def call(self, method: str, params: Json | None = None, *, deadline_ms: int = 0) -> Any:
        asked = params or {}
        if method == "run.get":
            receipt = {"terminal_state": self.state, "checks": [PASSED]}
            project = {"project": {"project_id": "p"}, "goal": "Φτιάξε το a.py"}
            return {"contract": project, "receipt": receipt}
        if method == "run.events":
            page = [event for event in self.events if event["run_seq"] > asked["after_seq"]][:2]
            return {"events": page, "last_seq": page[-1]["run_seq"], "head_seq": len(self.events)}
        assert method == "store.get_blob" and asked["project_id"] == "p"
        return {"data_hex": self.blobs[int(asked["sha256"])].hex()}


def test_a_run_becomes_a_draft_that_waits_for_its_yes() -> None:
    draft = draft_of_run(Recorded(), "run-1", "task-1", "teacher")
    assert draft["steps"] == [{"did": "write: a.py", "saw": "ok, 2 γραμμές"}]
    assert (draft["written"], draft["answer"]) == (["x = 1\ny = 2\n"], "Έτοιμο.")
    assert code_of(draft) == "ERR_LESSON_NOT_APPROVED"
    read_lesson(draft | {"approved": {"by": "owner", "sha256": approval_digest(draft)}})
    with pytest.raises(MemoryFailure, match="has not succeeded"):
        draft_of_run(Recorded("failed"), "run-1", "task-1", "teacher")


# The author and the money


def test_an_author_is_a_program_that_answers_in_json() -> None:
    program = (
        "import json, sys\nask = json.load(sys.stdin)\n"
        "said = {'text': ask['lesson']['goal'], 'tokens': ask['round'], 'cost_usd': None}\n"
        "print(json.dumps(said))"
    )
    request = Request(a_lesson(), 2, "πριν", ("λάθος",))
    written = CommandAuthor([sys.executable, "-c", program]).write(request)
    assert (written.text, written.tokens, written.cost_usd) == (a_lesson().goal, 2, None)
    for wrong in ("print('no')", "raise SystemExit(3)", "print('{}')", "print('[1]')"):
        with pytest.raises(MemoryFailure) as caught:
            CommandAuthor([sys.executable, "-c", wrong]).write(request)
        assert caught.value.code == "ERR_AUTHOR"
    slow = "input(); import time; time.sleep(9)"
    with pytest.raises(MemoryFailure, match="gave no answer"):
        CommandAuthor([sys.executable, "-c", slow], seconds=0.5).write(request)


class Budget:
    """The kernel, with an answer for a reservation."""

    def __init__(self, refusal: str = "") -> None:
        self.refusal = refusal
        self.calls: list[tuple[str, Json]] = []

    def call(self, method: str, params: Json | None = None, *, deadline_ms: int = 0) -> Any:
        self.calls.append((method, params or {}))
        if self.refusal:
            raise KernelError(code=self.refusal, message="nothing is left", outcome="answered")
        return {"entry_id": "entry-1"}


def test_money_is_set_aside_in_the_kernel_and_what_nobody_counted_stays_charged() -> None:
    kernel = Budget()
    purse = KernelPurse(kernel, run_id="run-1", lease_epoch=3, provider_id="local")
    assert purse.set_aside("x-1", 1, Need(500, None)) == ""
    purse.settle("x-1", 120, 0.5)
    purse.settle("x-1", None, None)
    reserve, used, unknown = (params for _, params in kernel.calls)
    assert (reserve["tokens_high"], reserve["cost_usd_high"], reserve["lease_epoch"]) == (
        500,
        None,
        3,
    )
    assert (used["outcome"], used["tokens"], used["cost_usd"]) == ("used", 120, 0.5)
    assert unknown["outcome"] == "unknown"
    assert "tokens" not in unknown
    empty = KernelPurse(Budget("ERR_BUDGET_EXHAUSTED"), run_id="r", lease_epoch=1, provider_id="p")
    assert empty.set_aside("x-1", 1, Need(1, None)) == "nothing is left"
    broken = KernelPurse(Budget("ERR_STALE_LEASE"), run_id="r", lease_epoch=1, provider_id="p")
    with pytest.raises(KernelError):
        broken.set_aside("x-1", 1, Need(1, None))


def test_a_fixed_number_of_tokens_is_a_purse_too(tmp_path: Path) -> None:
    place = tmp_path / "purse.json"
    purse = LimitPurse(place, 1000)
    assert purse.set_aside("x-1", 1, Need(700, None)) == ""
    purse.settle("x-1", 200, None)
    assert purse.set_aside("x-2", 2, Need(800, None)) == ""
    assert "801 tokens are wanted" in purse.set_aside("x-3", 3, Need(801, None))
    # After a crash the same round is not charged twice, and what nobody counted stays charged.
    again = LimitPurse(place, 1000)
    assert again.set_aside("x-2", 2, Need(800, None)) == ""
    again.settle("x-2", None, None)
    assert again.set_aside("x-3", 3, Need(1, None)) != ""


def test_the_program_makes_a_draft_takes_a_yes_and_refuses_the_rest(tmp_path: Path) -> None:
    draft, lesson = tmp_path / "draft.json", tmp_path / "lesson.json"
    draft.write_text(json.dumps(lesson_json(), ensure_ascii=False))
    digest = approval_digest(lesson_json())
    base = ["approve", "--draft", str(draft), "--out", str(lesson)]
    assert main([*base, "--sha256", "0" * 64]) == 1
    assert not lesson.exists()
    assert main([*base, "--sha256", digest]) == 0
    assert read_lesson(json.loads(lesson.read_text())).sha256 == digest
    private = lesson_json(goal=f"{SOMEBODYS_HOME}/x")
    draft.write_text(json.dumps(private))
    assert main([*base, "--sha256", approval_digest(private)]) == 1
