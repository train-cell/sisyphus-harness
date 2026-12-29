"""Only a proven run that the person has read teaches anything, and nothing private leaves it."""

from __future__ import annotations

import itertools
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
from harness_protocol.client import KernelClient, KernelError, Token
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
    """A run in the real kernel. A worker with its lease writes the events, in the form in which the
    runtime writes them. That a run of the runtime itself has this form is shown by
    `packages/runtime/test/loop/lesson.test.ts`."""

    def __init__(self, lab: Lab) -> None:
        self._system = lab.system
        self._numbers = itertools.count(1)
        contract = json.loads(CASE_FILE.read_text())["contract_template"]
        self._project: str = contract["project"]["project_id"]
        self._base = contract["base_revision"]
        self._checks = [check["check_id"] for check in contract["acceptance_checks"]]
        self.run_id = f"run-{lab.session(project=self._project)}"
        contract |= {
            "run_id": self.run_id,
            "session_id": lab.session(project=self._project),
            "goal": "Φτιάξε το a.py",
        }
        grant = lab.system.call("run.submit", {"contract": contract})
        assert isinstance(grant, dict)
        self._worker = KernelClient.connect_with(
            lab.home / "run/kernel.sock", Token(grant["run_token"])
        )

    def writes(self, kind: str, payload: Json, **more: Any) -> None:
        self._worker.call(
            "run.append_event",
            {"run_id": self.run_id, "event_type": kind, "payload": payload, **more},
        )

    def begins(self) -> None:
        payload = {"phase": "input", "turn": 1}
        self.writes("status", payload, next_state="running")

    def keeps(self, piece: bytes) -> str:
        """A piece of a message, kept before the event that names it."""
        blob = self._system.call(
            "store.put_blob",
            {
                "project_id": self._project,
                "retention_class": "session",
                "data_hex": piece.hex(),
            },
        )
        assert isinstance(blob, dict)
        return f"evidence://{blob['sha256']}"

    def answers(self, message: Json | list[str]) -> None:
        """An answer of the model: a message, or the names of its pieces."""
        payload: Json = {"phase": "answer", "turn": next(self._numbers)}
        if isinstance(message, list):
            self.writes("status", payload | {"message": message})
        else:
            self.writes("status", payload, message={"content": told(message)})

    def uses(self, tool: str = "write", tool_class: str = "write", *, times: int = 1) -> None:
        for number in range(times):
            call = {"call_id": f"k{number + 1}", "tool": tool}
            begin = {**call, "tool_class": tool_class, "summary": "a.py"}
            self.writes("tool_start", begin)
            saw = {"role": "toolResult", "content": [{"type": "text", "text": "ok, 2 γραμμές"}]}
            self.writes("tool_result", {**call, "ok": True}, message={"content": told(saw)})

    def ends(self, state: str = "succeeded") -> str:
        """The run is over. It gives its number."""
        kept = self.keeps(b"2 passed")
        outcome = "passed" if state == "succeeded" else "failed"
        checks: list[Json] = [
            {"check_id": name, "outcome": outcome, "detail": "2 passed", "evidence": kept}
            for name in self._checks
        ]
        nothing = dict.fromkeys(
            ("input_uncached_tokens", "input_cached_tokens", "output_tokens", "cost_usd")
        )
        receipt: Json = {
            "run_id": self.run_id, "terminal_state": state, "checks": checks, "evidence": [kept],
            "base_revision": self._base, "approvals": [], "outstanding_effects": [],
            "started_utc": "2026-12-23T18:00:00Z", "finished_utc": "2026-12-23T18:00:01Z",
            "usage": nothing, "corrections": [], "rollback_available": False,
        }  # fmt: skip
        if state != "succeeded":
            receipt["state_reason"] = "check_failed"
        self.writes("status", {"phase": "checks"}, next_state="verifying")
        self._worker.call("run.finish", {"run_id": self.run_id, "receipt": receipt})
        self._worker.close()
        return self.run_id


def told(message: Json) -> str:
    return json.dumps(message, ensure_ascii=False)


def calling(tool: str = "write", arguments: Json | None = None) -> Json:
    given = arguments or {"path": "a.py", "text": "x = 1\ny = 2\n"}
    call = {"type": "toolCall", "id": "k1", "name": tool, "arguments": given}
    return {"role": "assistant", "content": [{"type": "text", "text": "Γράφω."}, call]}


READY = {"role": "assistant", "content": [{"type": "text", "text": "Έτοιμο."}]}


def run_with(
    lab: Lab,
    state: str = "succeeded",
    tool: str = "write",
    tool_class: str = "write",
    arguments: Json | None = None,
) -> str:
    run = Recorded(lab)
    run.begins()
    run.answers(calling(tool, arguments))
    run.uses(tool, tool_class)
    run.answers(READY)
    return run.ends(state)


def draft(lab: Lab, run_id: str) -> Json:
    return draft_of_run(lab.system, run_id, "task-1", "teacher")


def test_a_run_becomes_a_draft_that_waits_for_its_yes(lab: Lab) -> None:
    made = draft(lab, run_with(lab))
    assert made["steps"] == [{"did": "write: a.py", "saw": "ok, 2 γραμμές"}]
    assert (made["goal"], made["written"]) == ("Φτιάξε το a.py", ["x = 1\ny = 2\n"])
    assert (made["answer"], made["from_outside"]) == ("Έτοιμο.", [])
    assert code_of(made) == "ERR_LESSON_NOT_APPROVED"
    read_lesson(made | {"approved": {"by": "owner", "sha256": approval_digest(made)}})
    with pytest.raises(MemoryFailure, match="has not succeeded"):
        draft(lab, run_with(lab, "failed"))


def test_the_teacher_is_the_model_that_the_run_has_written_down(lab: Lab) -> None:
    run = Recorded(lab)
    run.writes("status", {"phase": "setup", "model": "near/played"})
    run.begins()
    run.answers(calling())
    run.uses()
    run.answers(READY)
    run_id = run.ends()
    for said in (None, "near/played", "played"):
        made = draft_of_run(lab.system, run_id, "task-1", said)
        assert made["model_id"] == "near/played"
    with pytest.raises(MemoryFailure, match="was done by near/played, and not by big"):
        draft_of_run(lab.system, run_id, "task-1", "big")
    # An older record does not name it. Then somebody has to.
    old = run_with(lab)
    assert draft_of_run(lab.system, old, "task-1", "big")["model_id"] == "big"
    with pytest.raises(MemoryFailure, match="does not say which model"):
        draft_of_run(lab.system, old, "task-1", None)


def test_the_solution_is_known_in_whatever_way_it_was_written(lab: Lab) -> None:
    # An edit gives a list of places, and one of them is a single short line.
    edits = [{"from": 2, "text": "    return sum(xs)"}, {"from": 9, "text": "a = 1\nb = 2"}]
    arguments = {"path": "calc/total.py", "digest": "ab12", "edits": edits}
    made = draft(lab, run_with(lab, "succeeded", "edit", "edit", arguments))
    assert sorted(made["written"]) == ["    return sum(xs)", "a = 1\nb = 2"]
    lesson = read_lesson(approved(written=made["written"]))
    assert gives_away("In that place write `return  sum(xs)`.", lesson, ["return 0"])
    assert not gives_away("Write `return  sum(xs)`.", lesson, ["it was: return sum(xs)"])
    assert not gives_away("Add the numbers up, and return what comes out.", lesson, ["return 0"])
    # A command is a way to work. Only a text of several lines in it can be a file.
    for command, written in (("make test", []), ("cat > a <<E\nx y\nE", ["cat > a <<E\nx y\nE"])):
        run_id = run_with(lab, "succeeded", "run", "shell", {"command": command})
        assert draft(lab, run_id)["written"] == written


def test_a_long_message_is_read_in_all_its_pieces_or_not_at_all(lab: Lab) -> None:
    whole = told(calling(arguments={"path": "a.py", "text": "γραμμή ένα\n" * 50})).encode()
    # The cut goes through a Greek letter.
    middle = whole.index("γ".encode()) + 1
    is_whole = {True: [whole[:middle], whole[middle:]], False: [whole[:middle]]}
    for fits, pieces in is_whole.items():
        run = Recorded(lab)
        run.begins()
        run.answers([run.keeps(piece) for piece in pieces])
        run.uses()
        run.answers(READY)
        run_id = run.ends()
        if fits:
            assert draft(lab, run_id)["written"] == ["γραμμή ένα\n" * 50]
        else:
            with pytest.raises(MemoryFailure, match="is not kept any more"):
                draft(lab, run_id)


def test_words_of_others_stay_marked(lab: Lab) -> None:
    for tool_class, marks in (("network", ["network"]), ("mcp", ["mcp"]), ("shell", [])):
        made = draft(lab, run_with(lab, tool_class=tool_class, arguments={"q": "x"}))
        assert made["from_outside"] == marks
        value = made | {"approved": {"sha256": approval_digest(made)}}
        assert read_lesson(value).from_outside == tuple(marks)
        # The mark is part of what the person says yes to.
        assert code_of(value | {"from_outside": ["none"]}) == "ERR_LESSON_NOT_APPROVED"


def test_a_lesson_has_at_most_so_many_steps(lab: Lab) -> None:
    for steps, fits in ((400, True), (401, False)):
        run = Recorded(lab)
        run.begins()
        run.uses(times=steps)
        run_id = run.ends()
        if fits:
            assert len(draft(lab, run_id)["steps"]) == steps
        else:
            with pytest.raises(MemoryFailure, match="the run has 401 steps"):
                draft(lab, run_id)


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


def _run_with(lab: Lab, tokens: int) -> dict[str, Any]:
    """A run in the kernel with so many tokens, and what its worker says with every call."""
    contract = json.loads(CASE_FILE.read_text())["contract_template"]
    session = lab.session(project=contract["project"]["project_id"])
    contract |= {"run_id": "run-distill", "session_id": session, "caps": {"max_tokens": tokens}}
    lab.owner.call("run.submit", {"command_id": "cmd-1", "contract": contract})
    return {"run_id": "run-distill", "lease_epoch": 0, "provider_id": "local"}


def test_money_is_set_aside_in_the_kernel_and_what_nobody_counted_stays_charged(lab: Lab) -> None:
    lease = _run_with(lab, 1000)
    purse = KernelPurse(lab.system, **lease)
    assert purse.set_aside("x-1", Need(500, 0.0)) == ""
    # A worker that has lost the run is no purse without money. It is an error.
    with KernelClient.connect(lab.home, "system") as system:
        lost = KernelPurse(system, **{**lease, "lease_epoch": 7})
        with pytest.raises(KernelError) as caught:
            lost.set_aside("x-4", Need(1, 0.0))
    assert caught.value.code == "ERR_STALE_LEASE"
    purse.settle("x-1", 120, 0.0)
    # 880 are left. What nobody counted costs all that was set aside for it.
    assert purse.set_aside("x-2", Need(400, 0.0)) == ""
    purse.settle("x-2", None, None)
    assert "token" in purse.set_aside("x-3", Need(481, 0.0))
    assert purse.set_aside("x-3", Need(480, 0.0)) == ""


def test_the_kernel_takes_each_thing_once_also_from_two_students_in_one_run(lab: Lab) -> None:
    lease = _run_with(lab, 1000)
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
