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
from harness_memory.distill.rules import careful_count, gives_away
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Json
from harness_protocol.client import KernelError
from tests.harness_memory.distill_support import SOMEBODYS_HOME, a_lesson, approved, lesson_json
from tests.harness_memory.memory_support import Lab
from tests.harness_protocol.client_support import CASE_FILE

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
        (" ".join(("τηλ.", "210", "555", "0100")), "a phone number"),
        ("Bearer " + "abcd1234" * 3, "a secret"),
        ("postgres" + "://someone:" + "hidden" + "@db/x", "a secret"),
        ("AI" + "za" + "Sy4" * 11, "a secret"),
        ("-".join(("", "Users", "nobody", "x")), "a home folder"),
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
    # A name in another case is the same name, and a word that only looks like it is another one.
    assert private_in({"a": ["της Άννας", None]}, ["Άννα"]) != []
    assert private_in("του Γιώργου  ΠΑΠΑΔΟΠΟΥΛΟΥ,", ["Γιώργος Παπαδόπουλος"]) != []
    for name, text in (("Νίκος", "η νίκη"), ("Παύλος", "Παυλίνα"), ("Maria", "mariachi")):
        assert private_in(text, [name]) == [], text


def test_what_is_no_lesson_is_refused() -> None:
    wrongs: tuple[Any, ...] = (
        {}, approved(goal=" "), approved(steps=[{"did": "x"}]), approved(written="x"),
        approved(note="x"), approved(checks=[{}]), approved(task_id=""), [],
        # Where words of others came from is said, also when there were none.
        approved(from_outside=None), approved(from_outside=[1]),
    )  # fmt: skip
    for wrong in wrongs:
        assert code_of(wrong) == "ERR_LESSON", wrong


# From a run in the kernel


class Recorded:
    """The kernel with one finished run, as the runtime writes it (`packages/runtime`)."""

    def __init__(
        self,
        state: str = "succeeded",
        tool: str = "write",
        tool_class: str = "write",
        arguments: Json | None = None,
    ) -> None:
        given = arguments or {"path": "a.py", "text": "x = 1\ny = 2\n"}
        call = {"type": "toolCall", "id": "k1", "name": tool, "arguments": given}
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
            (
                "tool_start",
                {"call_id": "k1", "tool": tool, "tool_class": tool_class, "summary": "a.py"},
            ),
            (
                "tool_result",
                {"call_id": "k1", "tool": tool, "ok": True, "message": [handles[1]]},
            ),
            ("status", {"phase": "answer", "turn": 2, "message": [handles[2]]}),
            ("done", {}),
        ]
        self.events: list[Json] = [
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
        data = self.blobs[int(asked["sha256"])]
        return {"data_hex": data.hex(), "total": len(data)}


def test_a_run_becomes_a_draft_that_waits_for_its_yes() -> None:
    draft = draft_of_run(Recorded(), "run-1", "task-1", "teacher")
    assert draft["steps"] == [{"did": "write: a.py", "saw": "ok, 2 γραμμές"}]
    assert (draft["written"], draft["answer"]) == (["x = 1\ny = 2\n"], "Έτοιμο.")
    assert draft["from_outside"] == []
    assert code_of(draft) == "ERR_LESSON_NOT_APPROVED"
    read_lesson(draft | {"approved": {"by": "owner", "sha256": approval_digest(draft)}})
    with pytest.raises(MemoryFailure, match="has not succeeded"):
        draft_of_run(Recorded("failed"), "run-1", "task-1", "teacher")


def test_the_solution_is_known_in_whatever_way_it_was_written() -> None:
    # An edit gives a list of places, and one of them is a single short line.
    edits = [{"from": 2, "text": "    return sum(xs)"}, {"from": 9, "text": "a = 1\nb = 2"}]
    arguments = {"path": "calc/total.py", "digest": "ab12", "edits": edits}
    draft = draft_of_run(Recorded("succeeded", "edit", "edit", arguments), "run-1", "t", "m")
    assert sorted(draft["written"]) == ["    return sum(xs)", "a = 1\nb = 2"]
    lesson = read_lesson(approved(written=draft["written"]))
    assert gives_away("In that place write `return  sum(xs)`.", lesson, ["return 0"])
    assert not gives_away("Write `return  sum(xs)`.", lesson, ["it was: return sum(xs)"])
    assert not gives_away("Add the numbers up, and return what comes out.", lesson, ["return 0"])
    # A command is a way to work. Only a text of several lines in it can be a file.
    for command, written in (("make test", []), ("cat > a <<E\nx y\nE", ["cat > a <<E\nx y\nE"])):
        run = Recorded("succeeded", "run", "shell", {"command": command})
        assert draft_of_run(run, "run-1", "t", "m")["written"] == written


def test_a_long_message_is_read_in_all_its_pieces_or_not_at_all() -> None:
    run = Recorded(arguments={"path": "a.py", "text": "γραμμή ένα\n" * 50})
    whole = run.blobs[0]
    # The cut goes through a Greek letter.
    middle = whole.index("γ".encode()) + 1
    run.blobs = [whole[:middle], *run.blobs[1:], whole[middle:]]
    run.events[1]["payload"]["message"] = ["evidence://0", "evidence://3"]
    assert draft_of_run(run, "run-1", "t", "m")["written"] == ["γραμμή ένα\n" * 50]
    run.events[1]["payload"]["message"] = ["evidence://0"]
    with pytest.raises(MemoryFailure, match="is not kept any more"):
        draft_of_run(run, "run-1", "t", "m")


def test_words_of_others_stay_marked() -> None:
    for tool_class, marks in (("network", ["network"]), ("mcp", ["mcp"]), ("shell", [])):
        run = Recorded(tool_class=tool_class, arguments={"q": "x"})
        draft = draft_of_run(run, "run-1", "t", "m")
        assert draft["from_outside"] == marks
        value = draft | {"approved": {"sha256": approval_digest(draft)}}
        assert read_lesson(value).from_outside == tuple(marks)
        # The mark is part of what the person says yes to.
        assert code_of(value | {"from_outside": ["none"]}) == "ERR_LESSON_NOT_APPROVED"


def test_a_lesson_has_at_most_so_many_steps() -> None:
    run = Recorded()
    start: Json = run.events[2]
    for steps, fits in ((400, True), (401, False)):
        run.events[2:] = [{**start, "run_seq": number} for number in range(3, 3 + steps)]
        if fits:
            assert len(draft_of_run(run, "run-1", "t", "m")["steps"]) == steps
        else:
            with pytest.raises(MemoryFailure, match="the run has 401 steps"):
                draft_of_run(run, "run-1", "t", "m")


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
    with pytest.raises(MemoryFailure, match=r"no answer of the author in 0\.5 s"):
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
    assert purse.set_aside("x-1", Need(500, None)) == ""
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
    assert empty.set_aside("x-1", Need(1, None)) == "nothing is left"
    broken = KernelPurse(Budget("ERR_STALE_LEASE"), run_id="r", lease_epoch=1, provider_id="p")
    with pytest.raises(KernelError):
        broken.set_aside("x-1", Need(1, None))


def test_the_kernel_takes_each_thing_once_also_from_two_students_in_one_run(lab: Lab) -> None:
    contract = json.loads(CASE_FILE.read_text())["contract_template"]
    session = lab.session(project=contract["project"]["project_id"])
    contract |= {"run_id": "run-distill", "session_id": session, "caps": {"max_tokens": 1000}}
    lab.owner.call("run.submit", {"command_id": "cmd-1", "contract": contract})
    lease: Json = {"run_id": "run-distill", "lease_epoch": 0, "provider_id": "local"}
    # A call of the run itself has the number of our first round.
    lab.system.call(
        "guards.reserve", lease | {"attempt": 1, "tokens_high": 100, "cost_usd_high": 0.0}
    )
    purse = KernelPurse(lab.system, **lease)
    assert purse.set_aside("one-1", Need(300, 0.0)) == ""
    assert purse.set_aside("two-1", Need(300, 0.0)) == ""
    # Another process after a crash: it is the same thing, and it can be settled.
    again = KernelPurse(lab.system, **lease)
    assert again.set_aside("one-1", Need(300, 0.0)) == ""
    again.settle("one-1", 50, 0.0)
    assert "token" in again.set_aside("one-2", Need(551, 0.0))
    assert again.set_aside("one-3", Need(550, 0.0)) == ""


def test_a_fixed_number_of_tokens_is_a_purse_too(tmp_path: Path) -> None:
    place = tmp_path / "purse.json"
    purse = LimitPurse(place, 1000)
    assert purse.set_aside("x-1", Need(700, None)) == ""
    purse.settle("x-1", 200, None)
    assert purse.set_aside("x-2", Need(800, None)) == ""
    assert "801 tokens are wanted" in purse.set_aside("x-3", Need(801, None))
    # After a crash the same round is not charged twice, and what nobody counted stays charged.
    again = LimitPurse(place, 1000)
    assert again.set_aside("x-2", Need(800, None)) == ""
    again.settle("x-2", None, None)
    assert again.set_aside("x-3", Need(1, None)) != ""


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


@pytest.mark.parametrize(
    ("sign", "least"),
    [("7", 1), ("#", 1), ("ά", 1), ("ᾧ", 3), ("漢", 3), ("👩\u200d👧", 11), ("abc", 1)],
)
def test_the_length_of_a_skill_is_never_guessed_too_low(sign: str, least: int) -> None:
    """Some tokenizers make a token of every digit, and one of every byte of a rare sign."""
    assert careful_count(sign * 30) >= 30 * least
