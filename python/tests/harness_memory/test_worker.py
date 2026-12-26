"""The memory as a program of its own, as the daemon and the command line start it."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
from harness_memory.vault import Vault
from harness_memory.vault.index import Json
from harness_memory.worker import LINE_LIMIT, Memory
from tests.harness_memory.memory_support import PATIENCE_S, PROJECT, Lab, Program

CLAIM = {"project": PROJECT, "layer": "semantic", "title": "Θύρα", "body": "Η θύρα είναι 4470."}


def test_a_claim_goes_the_whole_way(person: Program) -> None:
    kept = person.ok("remember", claim=CLAIM)
    assert kept["is_new"] and kept["waits"]
    note = kept["note"]["note_id"]
    assert person.ok("search", project=PROJECT, query="θύρες")["hits"] == []
    (seen,) = person.ok("waiting", project=PROJECT)
    assert seen["body"].strip() == CLAIM["body"]
    person.ok("confirm", note=note, claim_sha256=seen["note"]["content_sha256"])
    answer = person.ok("search", project=PROJECT, query="θύρες")
    assert [hit["note_id"] for hit in answer["hits"]] == [note]
    assert answer["mode"] == "keyword" and answer["latency_ms"] > 0
    assert person.ok("still_there", project=PROJECT, notes=[note, "note-x"]) == [note]
    better = person.ok("correct", note=note, claim=CLAIM | {"body": "Η θύρα είναι 4480."})
    fixed = better["note"]
    person.ok("confirm", note=fixed["note_id"], claim_sha256=fixed["content_sha256"])
    (hit,) = person.ok("search", project=PROJECT, query="θύρα")["hits"]
    assert "4480" in hit["passage"]
    assert "gone" in person.ok("forget", note=fixed["note_id"])["explanation"]
    assert person.code("inspect", note=fixed["note_id"]) == "ERR_NOT_FOUND"
    assert person.ok("search", project=PROJECT, query="θύρα")["hits"] == []
    assert person.ok("rebuild") == [] and person.ok("problems") == []
    other = person.ok("remember", claim=CLAIM | {"body": "Η θύρα είναι 22."})["note"]
    named = {"note": other["note_id"], "claim_sha256": other["content_sha256"]}
    assert person.ok("reject", **named, reason="λάθος")["expired_reason"]
    assert person.ok("waiting", project=PROJECT) == []


def test_the_search_says_who_has_written_each_note(person: Program) -> None:
    day = CLAIM | {"layer": "episodic"}
    mine = person.ok("remember", claim=day)["note"]["note_id"]
    words = {"body": "Η θύρα είναι 4480.", "origin": "curator_job"}
    of_model = person.ok("remember", claim=day | words)["note"]["note_id"]
    answer = person.ok("search", project=PROJECT, query="θύρα")
    assert {hit["note_id"] for hit in answer["hits"]} == {mine, of_model}
    assert answer["origins"] == {mine: "user", of_model: "curator_job"}


def test_a_yes_names_the_claim_that_still_stands_beside_it(person: Program) -> None:
    def yes(note: Json) -> Json:
        named = {"note": note["note_id"], "claim_sha256": note["content_sha256"]}
        done: Json = person.ok("confirm", **named)
        assert not done["note"]["probation"]
        return done

    first = person.ok("remember", claim=CLAIM)["note"]
    done = yes(first)
    assert done["still_in_force"] == [] and done["explanation"] == "the note counts now"
    second = person.ok("correct", note=first["note_id"], claim=CLAIM | {"body": "Είναι 4480."})
    third = person.ok(
        "correct", note=second["note"]["note_id"], claim=CLAIM | {"body": "Η θύρα είναι 4490."}
    )
    done = yes(third["note"])
    assert done["still_in_force"] == [first["note_id"]]
    assert f"still count beside it: {first['note_id']}." in done["explanation"]
    hits = person.ok("search", project=PROJECT, query="θύρα")["hits"]
    assert {hit["note_id"] for hit in hits} == {first["note_id"], third["note"]["note_id"]}


def test_two_sessions_also_learn_which_claim_still_stands(lab: Lab, person: Program) -> None:
    first = person.ok("remember", claim=CLAIM)["note"]
    lab.yes(first["note_id"])
    second = person.ok("correct", note=first["note_id"], claim=CLAIM | {"body": "Είναι 4480."})
    no = {"note": second["note"]["note_id"], "claim_sha256": second["note"]["content_sha256"]}
    person.ok("reject", **no, reason="όχι")
    third = CLAIM | {"title": "Άλλη θύρα", "about": "άλλο", "body": "Η πίσω θύρα είναι 22."}
    for session in (lab.session(), lab.session()):
        done = person.ok("correct", note=no["note"], claim=third, session=session)
    assert done["waits"] == "" and done["still_in_force"] == [first["note_id"]]


def test_without_a_person_nobody_decides_for_them(lab: Lab, program: Program) -> None:
    note = program.ok("remember", claim=CLAIM)["note"]
    named = {"note": note["note_id"], "claim_sha256": note["content_sha256"]}
    assert program.code("confirm", **named) == "ERR_APPROVAL_REQUIRED"
    assert program.code("reject", **named, reason="x") == "ERR_APPROVAL_REQUIRED"
    assert program.code("forget", note=note["note_id"]) == "ERR_APPROVAL_REQUIRED"
    assert program.code("adopt", path="a.md", project=PROJECT) == "ERR_APPROVAL_REQUIRED"
    assert lab.vault.inspect(note["note_id"]).note["probation"]


def test_a_wrong_request_is_answered_and_the_next_one_works(program: Program) -> None:
    for line, code in (
        (b"", "ERR_JSON_SYNTAX"),
        (b"{", "ERR_JSON_SYNTAX"),
        (b"\xff\xfe", "ERR_JSON_UNICODE"),
        (b'{"id": "1", "id": "2"}', "ERR_JSON_DUPLICATE_KEY"),
        (b'{"id": "\\ud800"}', "ERR_JSON_UNICODE"),
        (b"[" * 100_000, "ERR_JSON_DEPTH"),
        (b"[]", "ERR_SCHEMA_TYPE"),
        (b'{"op": "problems"}', "ERR_SCHEMA_TYPE"),
        (b'{"id": 1, "op": "problems"}', "ERR_SCHEMA_TYPE"),
    ):
        answer = program.send(line)
        assert (answer["id"], answer["error"]["code"]) == (None, code), line[:40]
    for op in ("", "close", "answer", "_run", "__init__"):
        assert program.code(op) == "ERR_SCHEMA_ENUM"
    assert program.code("search", project=PROJECT) == "ERR_SCHEMA_REQUIRED"
    assert program.code("search", project=PROJECT, query=5) == "ERR_SCHEMA_TYPE"
    assert program.code("search", project=PROJECT, query="x", limit=True) == "ERR_SCHEMA_TYPE"
    assert program.code("search", project=PROJECT, query="x", all=1) == "ERR_SCHEMA_UNKNOWN_FIELD"
    assert program.code("still_there", project=PROJECT, notes="note-x") == "ERR_SCHEMA_TYPE"
    for claim, code in (
        ([], "ERR_SCHEMA_TYPE"),
        ({}, "ERR_SCHEMA_REQUIRED"),
        (CLAIM | {"trusted": True}, "ERR_SCHEMA_UNKNOWN_FIELD"),
        (CLAIM | {"tags": "a"}, "ERR_SCHEMA_TYPE"),
        (CLAIM | {"tags": ["a", 1]}, "ERR_SCHEMA_TYPE"),
        (CLAIM | {"confidence": True}, "ERR_SCHEMA_TYPE"),
        (CLAIM | {"title": None}, "ERR_SCHEMA_TYPE"),
        (CLAIM | {"layer": "../.."}, "ERR_NOTE_MEMBER"),
        (CLAIM | {"project": "a/b"}, "ERR_NOTE_MEMBER"),
    ):
        assert program.code("remember", claim=claim) == code, claim
    good = CLAIM | {"tags": ["a", "β"], "confidence": 1}
    assert program.ok("remember", claim=good)["is_new"]


def test_a_forget_that_was_cut_off_is_finished_at_the_start(lab: Lab) -> None:
    lab.file("10_episodic/one.md")
    lab.file("10_episodic/two.md")
    marks = lab.home / "state/memory-forget"
    marks.mkdir()
    (marks / "note-one").write_text(PROJECT)
    assert Program(lab.home).end() == (0, "")
    assert [path.name for path in marks.iterdir()] == []
    assert lab.found("κείμενο") == ["two"]


def test_an_emptied_index_is_filled_by_a_rebuild(lab: Lab, program: Program) -> None:
    lab.file("10_episodic/one.md")
    assert program.ok("problems") == []
    lab.index.sync(PROJECT, [])
    program.ok("rebuild")
    assert lab.index.note("note-one") is not None


def test_a_fault_of_our_own_is_an_answer_without_the_words_of_a_note(
    lab: Lab, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    memory = Memory(lab.home, lab.system)

    def broken(*_: object, **__: object) -> None:
        raise ValueError("Η Ελένη έχει αλλεργία")

    # stands in: a fault of ours that nobody knows yet. One that is known gets repaired.
    monkeypatch.setattr(Vault, "problems", broken)
    answer = memory.answer(b'{"id": "1", "op": "problems"}')
    monkeypatch.undo()
    assert answer["id"] == "1" and answer["error"]["code"] == "ERR_INTERNAL"
    log = capsys.readouterr().err
    assert log.startswith("ValueError at test_worker.py:")
    assert "Ελένη" not in log + str(answer)
    assert memory.answer(b'{"id": "2", "op": "problems"}') == {"id": "2", "ok": []}
    memory.close()


def test_it_ends_when_nobody_asks_and_when_its_input_closes(lab: Lab) -> None:
    idle = Program(lab.home, "--idle-seconds", "0.2")
    started = time.monotonic()
    # Without the option it would wait five minutes.
    assert idle.process.wait(PATIENCE_S) == 0
    assert time.monotonic() - started < PATIENCE_S
    assert idle.end() == (0, "")
    assert Program(lab.home).end() == (0, "")


def test_a_line_without_an_end_is_not_a_request(lab: Lab) -> None:
    program = Program(lab.home)
    request = json.dumps({"id": "1", "op": "remember", "claim": CLAIM}).encode()
    out, _ = program.process.communicate(request, timeout=PATIENCE_S)
    assert out == b"" and program.process.returncode == 0
    assert list((lab.home / "memory").rglob("*.md")) == []


def test_without_a_kernel_it_says_so(tmp_path: Path) -> None:
    code, errors = Program(tmp_path).end()
    assert code == 1
    assert errors.startswith("harness_memory: ERR_") and "Traceback" not in errors


def test_a_model_elsewhere_is_refused_at_the_start(lab: Lab) -> None:
    options = ("--embedding-url", "http://192.0.2.1:80", "--embedding-model", "small")
    code, errors = Program(lab.home, *options).end()
    assert code == 1 and "ERR_EMBEDDER" in errors


def test_a_line_that_is_too_long_is_the_last_one(lab: Lab) -> None:
    program = Program(lab.home)
    first = b'{"id": "1", "op": "problems"}\n'
    line = first + b"x" * (LINE_LIMIT * 2) + first
    out, errors = program.process.communicate(line, timeout=PATIENCE_S)
    one, two = [json.loads(line) for line in out.splitlines()]
    assert one == {"id": "1", "ok": []}
    assert two["error"]["code"] == "ERR_LINE_TOO_LARGE"
    assert (program.process.returncode, errors) == (0, b"")


def test_a_note_is_read_by_its_path_and_a_hidden_one_is_not_there(
    lab: Lab, program: Program
) -> None:
    lab.file("10_episodic/open.md", body="Η θύρα του API είναι 4470.")
    lab.file("10_episodic/hidden.md", body="Η θύρα είναι μυστική #noai")
    lab.file("10_episodic/ai-no.md", body="Η θύρα είναι μυστική", members="ai: no\n")
    lab.file("10_episodic/private/inside.md", body="Η θύρα είναι μυστική")
    seen = program.ok("inspect_at", project=PROJECT, rel_path="10_episodic/open.md")
    assert seen["rel_path"] == "10_episodic/open.md"
    assert "4470" in seen["body"]
    missing = program.ask("inspect_at", project=PROJECT, rel_path="10_episodic/nothing.md")
    assert missing["error"]["code"] == "ERR_NOT_FOUND"
    # A hidden note and a private one give the very answer that a path which is not there gives.
    for path in ("10_episodic/hidden.md", "10_episodic/ai-no.md", "10_episodic/private/inside.md"):
        assert program.ask("inspect_at", project=PROJECT, rel_path=path) == missing, path
    other = program.ask("inspect_at", project="proj-other", rel_path="10_episodic/open.md")
    assert other == missing
