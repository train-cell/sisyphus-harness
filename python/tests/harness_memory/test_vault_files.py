"""What may be read: every exclusion of plan §9.1 alone and together, broken files, and files that
change while they are read. With the real kernel."""

from __future__ import annotations

import itertools
import os
import subprocess
import sys
import threading
import time
import unicodedata
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_memory.errors import MemoryFailure
from harness_memory.vault.files import (
    DEPTH_LIMIT,
    NOTE_LIMIT,
    VaultFiles,
    checked_path,
    digest,
    is_private,
)
from harness_memory.vault.index import Json
from harness_memory.vault.sync import Known, _twins
from harness_protocol.client import KernelError
from tests.harness_memory.memory_support import PROJECT, Lab, claim

WORD = "μυστικόςκήπος"


def test_a_file_that_a_person_wrote_is_found_and_leaves_with_the_file(lab: Lab) -> None:
    path = lab.file("10_episodic/ημέρα.md", id="note-day", body="# Τίτλος\nΜιλήσαμε για τον κήπο.")
    assert lab.found("κηπο") == ["day"]
    path.unlink()
    assert lab.found("κήπο") == []


def _hide_by(lab: Lab, name: str, ways: tuple[str, ...]) -> None:
    """A note that is hidden in some ways."""
    folder = "10_episodic"
    if "private" in ways:
        folder += "/Private"
    members = "ai: false\n" if "ai" in ways else ""
    body = f"{WORD} #NoAI" if "noai" in ways else WORD
    header = {"valid_to": "2026-12-02T00:00:00Z"} if "expired" in ways else {}
    if "waits" in ways:
        header["probation"] = "true"
    if "project" in ways:
        header["project"] = "proj-beta"
    path = lab.file(f"{folder}/{name}.md", members, body, **header)
    if "link" in ways:
        real = lab.home / f"{name}.txt"
        path.rename(real)
        path.symlink_to(real)


WAYS = ("private", "ai", "noai", "expired", "waits", "project", "link")
MANY = [ways for size in range(len(WAYS) + 1) for ways in itertools.combinations(WAYS, size)]


def test_every_way_to_hide_a_note_holds_alone_and_together(lab: Lab) -> None:
    assert len(MANY) == 128
    for number, ways in enumerate(MANY):
        _hide_by(lab, f"n{number}", ways)
    assert lab.found(WORD) == ["n0"], "only the note without a way to hide"
    for number in range(1, len(MANY)):
        assert lab.found(f"note-n{number}") == [], MANY[number]
    # A person does not find these with a search either: they are in no index at all.
    never = {"private", "ai", "noai", "link", "project"}
    shown = {f"n{number}" for number, ways in enumerate(MANY) if not never & set(ways)}
    assert set(lab.found(WORD, for_ai=False)) == shown
    # And nobody is told that they are there.
    assert lab.vault.problems() == []


@pytest.mark.parametrize("name", ["private", "PRIVATE", "Prívate", "ｐｒｉｖａｔｅ", "private "])
def test_a_private_folder_is_private_however_it_is_written(name: str) -> None:
    assert is_private(name)
    assert is_private(unicodedata.normalize("NFD", name))
    assert not is_private("privates")


def test_links_and_strange_files_are_passed_over(lab: Lab, tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    lab.file("10_episodic/here.md", body=WORD)
    source = lab.home / "memory/10_episodic/here.md"
    (outside / "far.md").write_text(source.read_text().replace("note-here", "note-far"))
    vault = lab.home / "memory"
    (vault / "10_episodic/linked").symlink_to(outside)
    os.mkfifo(vault / "10_episodic/pipe.md")
    (vault / "10_episodic/folder.md").mkdir()
    (vault / "10_episodic/.hidden").mkdir()
    (vault / "10_episodic/.hidden/x.md").write_text(
        source.read_text().replace("note-here", "note-x")
    )
    (vault / "loose.md").write_text(source.read_text().replace("note-here", "note-loose"))
    (vault / "10_episodic/here.txt").write_text(source.read_text())
    assert lab.found(WORD, for_ai=False) == ["here"]
    # A whole layer that is a link leads nowhere either.
    (vault / "30_procedural").rmdir()
    (vault / "30_procedural").symlink_to(outside)
    assert lab.again().problems() == []
    assert lab.found(WORD, for_ai=False) == ["here"]


def test_a_file_with_a_second_name_is_not_read(lab: Lab, tmp_path: Path) -> None:
    path = lab.file("10_episodic/twice.md", body=WORD)
    os.link(path, tmp_path / "other")
    assert lab.found(WORD) == []
    (problem,) = lab.vault.problems()
    assert (problem.rel_path, problem.code) == ("10_episodic/twice.md", "ERR_NOTE_FILE")
    (tmp_path / "other").unlink()
    assert lab.found(WORD) == ["twice"]


def test_a_file_that_never_rests_is_a_problem_until_it_does(lab: Lab) -> None:
    path = lab.file("10_episodic/one.md", body=WORD)
    lab.file("10_episodic/two.md", body=WORD)
    kept = path.read_bytes()
    # Two programs that write into the note all the time, longer and shorter.
    restless = "import os, sys\nh = os.open(sys.argv[1], os.O_WRONLY)\n" + (
        "while True:\n    os.pwrite(h, b'  ', 9000)\n    os.ftruncate(h, 9000)\n"
    )
    writers = [subprocess.Popen([sys.executable, "-c", restless, str(path)]) for _ in range(2)]
    try:
        assert _is_busy(lab, "10_episodic/one.md")
    finally:
        for writer in writers:
            writer.kill()
            writer.wait()
    path.write_bytes(kept)
    assert lab.found(WORD) == ["one", "two"]


def _is_busy(lab: Lab, stored: str) -> bool:
    """Whether a read finds the file busy. One that comes between two writes gets the whole file."""
    end = time.monotonic() + 60
    while time.monotonic() < end:
        try:
            data, seen = lab.vault.files.read(stored)
        except MemoryFailure as failure:
            assert failure.code == "ERR_NOTE_BUSY"
            return True
        assert len(data) == seen.size
    return False


def _open_handles() -> int:
    return len(list(Path("/dev/fd").iterdir()))


def test_no_handle_stays_open(lab: Lab) -> None:
    lab.file("10_episodic/deep/er/one.md", body=WORD)
    (lab.home / "memory/10_episodic/link").symlink_to("deep")
    lab.vault.refresh()
    before = _open_handles()
    for number in range(20):
        lab.file("10_episodic/deep/er/one.md", body=f"{WORD} {number}")
        lab.vault.remember(claim(f"Σημείωση {number}.", layer="episodic"))
        with pytest.raises(MemoryFailure):
            lab.vault.files.create("10_episodic/link/x.md", b"x")
    # Fewer is fine: something that an earlier test left behind may be collected meanwhile.
    assert _open_handles() <= before


def test_a_note_has_a_largest_size(lab: Lab) -> None:
    path = lab.file("10_episodic/large.md", body="")
    path.write_bytes(path.read_bytes().ljust(NOTE_LIMIT, b"x"))
    lab.vault.refresh()
    assert lab.vault.problems() == []
    path.write_bytes(path.read_bytes() + b"x")
    (problem,) = lab.vault.problems()
    assert problem.code == "ERR_NOTE_FILE" and "256 KiB" in problem.reason


def test_large_notes_are_sent_in_several_messages(lab: Lab) -> None:
    # Four of them fit in one message. More would only make the search long, and it has ten seconds.
    for number in range(10):
        lab.file(f"10_episodic/n{number}.md", body=f"{WORD} " + "λέξη " * 28_000)
    lab.vault.refresh()
    assert lab.vault.problems() == []
    assert len(_patiently(lambda: lab.index.search(PROJECT, WORD, limit=50))) == 10


def _patiently[T](ask: Callable[[], T]) -> T:
    """Megabytes can take longer than a person would wait when the computer is busy with other
    things. The question is a read, so it may be asked again."""
    for _ in range(5):
        try:
            return ask()
        except KernelError as error:
            if error.code != "ERR_DEADLINE":
                raise
    return ask()


def test_a_file_without_rights_is_named_with_the_reason_of_the_system(lab: Lab) -> None:
    path = lab.file("10_episodic/closed.md", body=WORD)
    path.chmod(0)
    (problem,) = lab.vault.problems()
    assert (problem.rel_path, problem.reason) == ("10_episodic/closed.md", "Permission denied")
    path.chmod(0o600)
    assert lab.found(WORD) == ["closed"]


def test_a_vault_with_too_many_files_says_so_and_loses_nothing(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    files = [lab.file(f"10_episodic/{number}.md") for number in range(4)]
    assert len(lab.found("κείμενο")) == 4
    monkeypatch.setattr("harness_memory.vault.sync.NOTES_LIMIT", 3)
    for _ in range(2):
        with pytest.raises(MemoryFailure, match="ERR_VAULT_FULL"):
            lab.found("κείμενο")
    files.pop().unlink()
    assert len(lab.found("κείμενο")) == 3
    assert all(file.is_file() for file in files)


def test_a_folder_that_cannot_be_read_is_named(lab: Lab) -> None:
    lab.file("10_episodic/open.md", body=WORD)
    folder = lab.file("10_episodic/shut/one.md", body=WORD).parent
    lab.file("10_episodic/private/one.md", body=WORD).parent.chmod(0)
    deep = "/".join(["10_episodic", *("d" * DEPTH_LIMIT)])
    lab.file(f"{deep}/one.md", body=WORD)
    folder.chmod(0)
    try:
        named = [(problem.rel_path, problem.reason) for problem in lab.vault.problems()]
        assert named == [
            (deep, f"only {DEPTH_LIMIT} folders in a row are read"),
            ("10_episodic/shut", "Permission denied"),
        ]
        assert lab.found(WORD) == ["open"]
        (lab.home / "memory/10_episodic").chmod(0)
        assert [problem.rel_path for problem in lab.vault.problems()] == ["10_episodic"]
    finally:
        for closed in ("", "/shut", "/private"):
            (lab.home / f"memory/10_episodic{closed}").chmod(0o700)
    assert lab.found(WORD) == ["one", "open"]


def test_a_vault_can_be_held_in_a_home_that_never_ran(tmp_path: Path) -> None:
    with VaultFiles(tmp_path).alone():
        assert (tmp_path / "run/memory.lock").stat().st_mode & 0o777 == 0o600
    assert (tmp_path / "run").stat().st_mode & 0o777 == 0o700


def test_a_wish_to_be_hidden_counts_from_the_next_search(lab: Lab) -> None:
    path = lab.file("10_episodic/one.md", body=WORD)
    lab.file("10_episodic/two.md", body=WORD)
    other_process = lab.again()
    other_process.refresh()
    assert lab.found(WORD) == ["one", "two"]
    text = path.read_text()
    for change in (
        text.replace("---\nid", "---\nai: false\nid"),
        text + "\n#noai\n",
        text.replace("origin", "tags: [noai]\norigin"),
        text.replace("proj-alpha", "proj-beta"),
        text.replace("origin", "valid_to: 2026-12-01\norigin"),
        text.replace("---\nid", "---\nai: 'false\nid"),
    ):
        path.write_text(change)
        assert lab.found(WORD) == ["two"], change
        path.write_text(text)
        assert lab.found(WORD) == ["one", "two"]
    private = path.parent / "private"
    private.mkdir()
    path.rename(private / "one.md")
    assert lab.found(WORD) == ["two"]
    other_process.refresh()
    assert lab.found("note-one") == []


def test_a_note_that_moves_gets_the_rules_of_its_new_folder(lab: Lab) -> None:
    """The folder says the layer, and nothing in the file changes when a person moves it."""
    path = lab.file("10_episodic/a.md", body=WORD)
    working = lab.file("00_working/w.md", body=WORD)
    assert lab.found(WORD) == ["a"], "the week of the working note is over"
    fact = lab.home / "memory/20_semantic/a.md"
    path.rename(fact)
    assert lab.found(WORD) == [], "a fact waits for a yes, wherever it was before"
    lab.yes("note-a")
    assert lab.found(WORD) == ["a"]
    rule = lab.home / "memory/30_procedural/a.md"
    fact.rename(rule)
    assert lab.found(WORD) == [], "the yes was for a fact"
    rule.rename(path)
    working.rename(path.with_name("w.md"))
    assert lab.found(WORD) == ["a", "w"]
    # Two names that change places, also for a program that starts later.
    other = path.with_name("w.md")
    aside = path.with_name("aside.md")
    path.rename(aside)
    other.rename(path)
    aside.rename(other)
    lab.again().refresh()
    places = {name: lab.index.note(f"note-{name}") for name in ("a", "w")}
    assert {name: note and note["rel_path"] for name, note in places.items()} == {
        "a": "10_episodic/w.md", "w": "10_episodic/a.md",
    }  # fmt: skip


@pytest.mark.parametrize("wish", ["ai: false", "AI : no", '"ai": off', "ai:"])
def test_a_broken_header_that_asks_to_hide_the_note_is_not_named(lab: Lab, wish: str) -> None:
    path = lab.home / "memory/20_semantic/η-διάγνωση.md"
    for end in ("---\nκείμενο\n", ""):
        path.write_text(f"---\ntitle: Διάγνωση: βαριά\n{wish}\n{end}")
        assert lab.vault.problems() == []
    path.write_text("---\ntitle: Διάγνωση: βαριά\nai: true\n---\nai: false\n")
    assert [problem.code for problem in lab.vault.problems()] == ["ERR_NOTE_HEADER"]


def test_what_cannot_be_read_is_named_with_the_reason_and_is_not_in_the_index(lab: Lab) -> None:
    folder = lab.home / "memory/10_episodic"
    lab.file("10_episodic/good.md", body=WORD)
    lab.file("10_episodic/no-project.md", body=WORD, project="")
    lab.file("10_episodic/day.md", body=WORD, valid_from="χθες")
    lab.file("10_episodic/zone.md", body=WORD, valid_from="2026-12-01T10:00:00")
    lab.file("10_episodic/ended.md", body=WORD, ended="άλλαξε")
    lab.file("10_episodic/origin.md", body=WORD, origin="somebody")
    lab.file("10_episodic/sure.md", body=WORD, confidence="πολύ")
    lab.file("10_episodic/where.md", body=WORD, project="δικό μου έργο")
    lab.file("10_episodic/name.md", body=WORD, id="το όνομά μου")
    lab.file("10_episodic/nan.md", body=WORD, confidence="nan")
    lab.file("10_episodic/list.md", body=WORD, revision="[a, b]")
    lab.file("10_episodic/proof.md", body=WORD, evidence="κάπου το είδα")
    lab.file("10_episodic/big.md", body=WORD + "x" * 300_000)
    lab.file("10_episodic/latin.md")
    (folder / "latin.md").write_bytes("---\nid: x\n---\nκαφέ".encode("iso-8859-7"))
    (folder / "plain.md").write_text(WORD)
    lab.file("10_episodic/copy-1.md", body=WORD, id="note-copy")
    lab.file("10_episodic/copy-2.md", body=WORD, id="note-copy")
    problems = {problem.rel_path.split("/")[1]: problem for problem in lab.vault.problems()}
    codes = {name: problem.code for name, problem in problems.items()}
    assert codes == {
        "no-project.md": "ERR_NOTE_HEADER",
        "day.md": "ERR_NOTE_MEMBER",
        "zone.md": "ERR_NOTE_MEMBER",
        "ended.md": "ERR_NOTE_MEMBER",
        "origin.md": codes["origin.md"],
        "sure.md": "ERR_NOTE_MEMBER",
        "nan.md": "ERR_NOTE_MEMBER",
        "where.md": "ERR_NOTE_MEMBER",
        "name.md": "ERR_NOTE_MEMBER",
        "proof.md": "ERR_NOTE_MEMBER",
        "list.md": "ERR_NOTE_MEMBER",
        "big.md": "ERR_NOTE_FILE",
        "latin.md": "ERR_NOTE_FILE",
        "plain.md": "ERR_NOTE_HEADER",
        "copy-1.md": "ERR_NOTE_TWICE",
        "copy-2.md": "ERR_NOTE_TWICE",
    }
    assert "no project" in problems["no-project.md"].reason
    assert WORD not in repr(problems)
    assert lab.found(WORD, for_ai=False) == ["good"]
    # When the file is repaired, it comes in.
    lab.file("10_episodic/origin.md", body=WORD)
    assert sorted(lab.found(WORD)) == ["good", "origin"]
    assert "origin.md" not in {problem.rel_path for problem in lab.vault.problems()}


def test_two_names_that_differ_only_in_how_an_accent_is_stored_are_no_note(lab: Lab) -> None:
    path = lab.file("10_episodic/ώρα.md", id="note-hour")
    seen = lab.vault.files.look("10_episodic/ώρα.md")
    assert path.exists() and seen is not None
    both = {
        stored: Known(stored, "10_episodic/ώρα.md", seen, f"note-{number}", PROJECT, "")
        for number, stored in enumerate(["10_episodic/ώρα.md", "10_episodic/ω\u0301ρα.md"])
    }
    good, problems = _twins(both)
    assert good == [] and [problem.code for problem in problems] == ["ERR_NOTE_TWICE"] * 2


@pytest.mark.parametrize(
    "path",
    [
        "../secrets.md",
        "/etc/x.md",
        "20_semantic/../../x.md",
        "20_semantic/./x.md",
        "20_semantic//x.md",
        "20_semantic/private/x.md",
        "20_semantic/PRIVATE/x.md",
        "20_semantic/a/prívate/x.md",
        "20_semantic/a/pri\u0301vate/x.md",
        "20_Semantic/x.md",
        "10_episodic/x.md",
        "x.md",
        "20_semantic/.x.md",
        "20_semantic/.git/x.md",
        "20_semantic/x.txt",
        "20_semantic/a\\..\\x.md",
        "20_semantic/x\n.md",
        "20_semantic/" + "ω" * 200 + ".md",
        "20_semantic/" + "a/" * 9 + "x.md",
    ],
)
def test_a_new_path_stays_in_the_folder_of_its_layer(path: str) -> None:
    with pytest.raises(MemoryFailure) as failure:
        checked_path(path, "semantic")
    assert failure.value.code == "ERR_NOTE_PATH"


def test_a_new_note_goes_through_no_link_and_touches_no_file(lab: Lab, tmp_path: Path) -> None:
    folder = lab.home / "memory/20_semantic"
    (folder / "linked").symlink_to(tmp_path)
    for path in ("20_semantic/linked/x.md", "20_semantic/linked/deeper/x.md"):
        with pytest.raises(MemoryFailure) as failure:
            lab.vault.files.create(path, b"x")
        assert failure.value.code == "ERR_NOTE_PATH"
    assert list(tmp_path.iterdir()) == []
    (folder / "x.md").write_text("δικό μου")
    # On the usual macOS disk this is the same file.
    for name in ("x.md", "X.md") if (folder / "X.md").exists() else ("x.md",):
        with pytest.raises(MemoryFailure) as failure:
            lab.vault.files.create(f"20_semantic/{name}", b"y")
        assert failure.value.code == "ERR_NOTE_EXISTS"
    assert (folder / "x.md").read_text() == "δικό μου"
    assert [entry.name for entry in folder.iterdir() if entry.name.startswith(".")] == []


def test_what_a_person_wrote_in_the_meantime_is_never_overwritten(lab: Lab) -> None:
    path = lab.file("10_episodic/one.md", body=WORD)
    seen = digest(path.read_bytes())
    path.write_text("Το έγραψα εγώ.")
    with pytest.raises(MemoryFailure) as failure:
        lab.vault.files.replace("10_episodic/one.md", b"x", seen)
    assert failure.value.code == "ERR_NOTE_CHANGED"
    assert path.read_text() == "Το έγραψα εγώ."
    lab.vault.files.replace("10_episodic/one.md", b"x", digest(path.read_bytes()))
    assert path.read_text() == "x"
    assert [entry.name for entry in path.parent.iterdir()] == ["one.md"]


def test_a_folder_that_becomes_a_link_leads_nowhere(lab: Lab, tmp_path: Path) -> None:
    lab.file("10_episodic/sub/one.md", body=WORD)
    assert lab.found(WORD) == ["one"]
    folder = lab.home / "memory/10_episodic/sub"
    folder.rename(tmp_path / "moved")
    folder.symlink_to(tmp_path / "moved")
    with pytest.raises(MemoryFailure):
        lab.vault.files.read("10_episodic/sub/one.md")
    assert lab.vault.files.look("10_episodic/sub/one.md") is None
    assert lab.found(WORD) == []


def test_a_note_that_is_edited_all_the_time_is_never_half_in_the_index(lab: Lab) -> None:
    path = lab.file("10_episodic/busy.md", body="αρχή " + "α" * 2000 + " τέλος")
    text = path.read_text()
    stop = threading.Event()

    def edit() -> None:
        for letter in itertools.cycle("βγδεζηθ"):
            if stop.is_set():
                return
            path.write_text(text.replace("α" * 2000, letter * 2000))

    editor = threading.Thread(target=edit)
    editor.start()
    try:
        for _ in range(60):
            lab.vault.refresh()
            for hit in lab.index.search(PROJECT, "note-busy", limit=5):
                assert "αρχή" in hit["passage"]
            found = lab.index.search(PROJECT, "τέλος", limit=5)
            assert len(found) <= 1
    finally:
        stop.set()
        editor.join()
    assert lab.found("τέλος") == ["busy"]


def test_a_note_that_changes_while_it_is_sent_and_changes_back_is_sent_again(lab: Lab) -> None:
    path = lab.file("10_episodic/one.md", body=WORD)
    text = path.read_text()
    ask = lab.index.sync

    def somebody_writes_meanwhile(project: str, stamps: list[tuple[str, str]]) -> Json:
        answer = ask(project, stamps)
        path.write_text(text + "μισή πρόταση")
        return answer

    # watches: the real index. Somebody writes after its answer.
    lab.index.sync = somebody_writes_meanwhile  # type: ignore[method-assign]
    lab.vault.refresh()
    assert lab.index.note("note-one") is None
    lab.index.sync = ask  # type: ignore[method-assign]
    path.write_text(text)
    assert lab.found(WORD) == ["one"]


def test_a_writer_that_died_leaves_nothing_that_counts(lab: Lab) -> None:
    rest = lab.home / "memory/10_episodic/.writing-0011223344556677"
    rest.write_text("μισό")
    # A person may give a file nearly the same name.
    own = [rest.with_name(name) for name in (".writing-notes.md", ".writing-0011223344556677.md")]
    for file in own:
        file.write_text("δικό μου")
    lab.vault.refresh()
    assert not rest.exists()
    assert [file.read_text() for file in own] == ["δικό μου"] * 2


def test_a_note_whose_file_cannot_be_kept_is_not_remembered(lab: Lab) -> None:
    folder = lab.home / "memory/20_semantic"
    folder.chmod(0o500)
    try:
        with pytest.raises(MemoryFailure) as failure:
            lab.vault.remember(claim())
        assert failure.value.code == "ERR_NOTE_PATH"
    finally:
        folder.chmod(0o700)
    assert lab.found("θύρα", for_ai=False) == []
