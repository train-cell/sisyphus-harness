"""What the third look at the export has found (plan §10.8 "Where the PR goes", gate M5: "seeded
personal data never reaches a public bundle"). Every test here was red once but the ones that say
"is left alone". Nobody here is a real person."""

from __future__ import annotations

import json
import os
import plistlib
import sqlite3
import struct
import subprocess
import sys
import zlib
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from harness_dev.owner_words import FULL_NAME
from harness_evolve.overlay.export.look import Found, Reader
from harness_evolve.overlay.export.person import Person
from harness_evolve.overlay.export.series import message_for
from harness_evolve.overlay.names import BASE
from scan_private import Policy
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import Repo
from tests.harness_evolve.overlay.place import Place, a_place
from tests.harness_protocol.client_support import REPO_ROOT as PROJECT

NAME, FAMILY = "Θρασύβουλος Καρατζόπουλος", "Καρατζόπουλος"
SIGN = ("--name", "A. Contributor", "--mail", "contributor@example.org")
POLICY = Policy.load(PROJECT / "policy/private-scan.toml")
WORDS = {NAME: FULL_NAME, "thrasos": "login name"}


def looked(
    data: str | bytes,
    words: dict[str, str] = WORDS,
    path: str = "docs/x.bin",
    policy: Policy = POLICY,
) -> list[Found]:
    """stands in: the kernel, which alone knows the stored secrets, as in `test_forms.py`."""
    reader = Reader(policy, Person(dict(words)), (), lambda text: text)
    whole = data if isinstance(data, bytes) else data.encode()
    return [*reader.name(path), *reader.file(path, whole)]


# ---------- the name ----------


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("Στάθης Ελευθεριάδης", "by Eleftheriadis"),
        ("Νεκτάριος Ευθυμιάδης", "by Nektarios Efthymiadis"),
        ("Nektarios Efthymiadis", "το έγραψε ο Ευθυμιάδης"),
        ("Aristeidis Lefkaditis", "του Λευκαδίτη"),
        ("Αρίσταρχος Παυλόπουλος", "Paylopoylos"),
        ("Αρίσταρχος Παυλόπουλος", "Paulopoulos"),
        ("Νίκανδρος Αυγερινός", "o Augerinos"),
        ("Μηνάς Σταυρίδης", "toy Stayridh"),
    ],
)
def test_a_name_is_found_as_a_passport_writes_it(name: str, text: str) -> None:
    """`ευ` and `αυ` are `ef` and `af` before many letters, and `ey` or `eu` on a keyboard. Of 65
    usual family names 9 left as they stand in a passport, and 26 as people type them."""
    assert [one.kind for one in looked(text, {name: FULL_NAME})] == ["your full name"]


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("Σάββας Καραγιάννης", "Karayannis"),
        ("Σάββας Καραγιάννης", "Karayiannis"),
        ("Νίκος Παπαγιαννόπουλος", "Papayannopoulos"),
        ("Nikos Papayannopoulos", "ο Παπαγιαννόπουλος"),
        ("Πέτρος Ραγιάς", "by Rayas"),
        ("Νίκος Παπαϊωάννου", "by Papayoannou"),
        ("Στέλιος Νικολαΐδης", "by Nikolaydis"),
        ("Γιώργος Ζαΐμης", "by Zaymis"),
        ("Νίκος Μπαϊρακτάρης", "by Bayraktaris"),
        ("Ελένη Αϊβαλιώτη", "by Ayvalioti"),
        ("Ελένη Μιχαηλίδου", "Michaylidou"),
        ("Ελένη Μιχαηλίδου", "Michaelidou"),
    ],
)
def test_a_y_before_a_vowel_is_no_upsilon(name: str, text: str) -> None:
    """`αγια` is `aya` in many a passport. To read every `ay` as `αυ` lost these."""
    assert [one.kind for one in looked(text, {name: FULL_NAME})] == ["your full name"]


@pytest.mark.parametrize(
    ("name", "path", "text"),
    [
        (NAME, "yarn.lock", "git+ssh://git@github.com/tkaratzopoulos/x.git"),
        (NAME, "src/tkaratzopoulos.py", "x"),
        (NAME, "docs/x.md", "@karatzopoulosth, karatzopoulosdev.gr"),
        (NAME, "docs/x.md", "@tkaratzopoylos"),
        ("Στέλιος Ράπτης", "docs/x.md", "https://github.com/sraptis/x"),
    ],
)
def test_an_account_that_is_made_out_of_a_name_is_found(name: str, path: str, text: str) -> None:
    """The first letter of one name and the other name: so most accounts are called."""
    assert "your full name" in {
        one.kind.split(": ")[-1] for one in looked(text, {name: FULL_NAME}, path)
    }


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("Στέλιος Ράπτης", "raptiles and a therapist"),
        ("Μαρία Πέτρου", "ο Πέτρος και το πετρέλαιο"),
        ("Ανδρέας Οικονόμου", "microeconomics"),
        ("Παύλος Μακρής", "macro, makro, ένα μακρύ όνομα"),
        ("Θανάσης Αυγέρης", "average, aver, a very long line"),
    ],
)
def test_a_word_with_a_part_of_a_name_in_it_is_left_alone(name: str, text: str) -> None:
    assert looked(text, {name: FULL_NAME}) == []


# ---------- a phone ----------


@pytest.mark.parametrize(
    "text",
    ["τηλ. 210" + "1234567", "<a href='tel:210" + "1234567'>", "(210) 123" + "4567",
     "6912 34 " + "56 78", "https://wa.me/3069" + "12345678", '"phone": 2310' + "123456"],
)  # fmt: skip
def test_a_phone_is_found_as_greeks_write_it(text: str) -> None:
    assert [one.rule for one in looked(text)] == ["phone"]


@pytest.mark.parametrize(
    "text",
    ["2147483647", "size = 2345678901", "tel. 2100000000", "phone: 1735372800", "(210) items",
     "telemetry 2101234567890", "6912 34 56 78 90 12", "microphones 2 34 56"],
)  # fmt: skip
def test_a_number_that_is_no_phone_is_left_alone(text: str) -> None:
    assert looked(text) == []


# ---------- a file ----------


def database(folder: Path, *rows: tuple[object, ...], mode: str = "delete") -> bytes:
    with sqlite3.connect(folder / "a.db") as held:
        held.execute(f"PRAGMA journal_mode = {mode}")
        held.execute("CREATE TABLE people (id INTEGER PRIMARY KEY, name, city)")
        held.executemany("INSERT INTO people (name, city) VALUES (?, ?)", rows)
    held.close()
    return (folder / "a.db").read_bytes()


@pytest.mark.parametrize(
    ("row", "mode"),
    [
        (("καρατζόπουλος", "αθήνα"), "delete"),
        (("thrasos", "admin"), "delete"),
        (("thrasos", "admin"), "wal"),
        ((zlib.compress(FAMILY.encode()), "x"), "delete"),
    ],
)
def test_the_values_of_a_database_are_read_one_by_one(
    tmp_path: Path, row: tuple[object, ...], mode: str
) -> None:
    """Nothing stands between two values of a row, so a name had the next one glued to it."""
    assert any(one.rule == "owner-data" for one in looked(database(tmp_path, row, mode=mode)))


def test_a_database_without_the_person_is_left_alone(tmp_path: Path) -> None:
    rows = [("somebody", "βόλος"), (7, None), (b"\0\1\2", 1.5)]
    assert looked(database(tmp_path, *rows)) == []


def test_a_build_of_python_without_deserialize_counts_a_database_as_unreadable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Some builds of Python leave out `Connection.deserialize`. Then the database cannot be read,
    and that is one more unreadable file, not a crash of the export."""
    data = database(tmp_path, ("somebody", "βόλος"))
    real = sqlite3.connect

    class Without:
        def __init__(self, held: sqlite3.Connection) -> None:
            self._held = held

        def __getattr__(self, name: str) -> object:
            if name == "deserialize":
                raise AttributeError("'sqlite3.Connection' object has no attribute 'deserialize'")
            return getattr(self._held, name)

    # stands in: a build of Python without this method. Everything else is the real one.
    monkeypatch.setattr(sqlite3, "connect", lambda *args, **kwargs: Without(real(*args, **kwargs)))
    assert "unreadable" in {one.rule for one in looked(data, path="assets/a.db")}


def array(text: str) -> bytes:
    """As `numpy.save` writes an array of texts."""
    about = f"{{'descr': '<U{len(text)}', 'fortran_order': False, 'shape': (1,), }}\n".encode()
    return b"\x93NUMPY\1\0" + struct.pack("<H", len(about)) + about + text.encode("utf-32-le")


FILES: dict[str, Callable[[], bytes]] = {
    "four bytes for a letter": lambda: array(FAMILY),
    "four bytes for a Latin letter": lambda: array("Karatzopoulos"),
    # The length of a text stands before it, and here it is the letter `W`, or `m`.
    "a list of properties": lambda: plistlib.dumps({"a": "thrasos"}, fmt=plistlib.FMT_BINARY),
    "CBOR": lambda: b"\xa1\x61a\x6dkaratzopoulos\xff\0\xfe\xfd",
}


@pytest.mark.parametrize("name", FILES)
def test_a_name_with_a_letter_of_the_program_beside_it_is_found(name: str) -> None:
    assert any(one.rule == "owner-data" for one in looked(FILES[name]()))


@pytest.mark.parametrize("bits", [15, -15])
def test_a_small_packed_file_is_read_whatever_its_size(bits: int) -> None:
    """The guide says "also when it is small". 4 of 10 below 200 bytes were no finding at all."""
    missed = []
    for size in range(120):
        text = " ".join(f"{number * 7919 % 997:03}" for number in range(size)) + f" {FAMILY}"
        packs = zlib.compressobj(9, zlib.DEFLATED, bits)
        if not looked(packs.compress(text.encode()) + packs.flush()):
            missed.append(size)
    assert missed == []


def test_a_file_that_looks_packed_by_chance_is_read_as_it_is_too() -> None:
    """These few bytes can be unpacked, and nothing comes out of it but noise."""
    data = b"\x93\x80\0karatzopoulos\0\x20"
    assert zlib.decompress(data, -15)
    assert any(one.rule == "owner-data" for one in looked(data))


@pytest.mark.parametrize(
    ("wrong", "meant"),
    [("cp1252", "cp1253"), ("latin-1", "cp1253"), ("cp1252", "utf-8"), ("cp1253", "utf-8")],
)
def test_greek_that_was_saved_by_mistake_with_other_letters_is_read(wrong: str, meant: str) -> None:
    """`Êáñáôæüðïõëïò`: every Greek has seen this, and a web page turns it back."""
    said = "".join(
        bytes([one]).decode(wrong, "ignore") or chr(one) for one in f"ο {FAMILY}".encode(meant)
    )
    assert [one.how for one in looked(said, path="docs/x.md")] == [("misread",)]


def test_the_list_of_the_project_lets_no_name_of_a_person_out() -> None:
    """Whoever writes the release has written it for their own names, and nobody would be told."""
    policy = Policy(POLICY.placeholder_users, POLICY.mail_domains, (("owner-data", "docs/**"),))
    assert looked(f"ο {FAMILY}\n", path="docs/thanks.md", policy=policy)


def test_a_change_beside_a_public_line_is_no_finding() -> None:
    """Whoever stands in `AUTHORS` could not change the line below their own name."""
    before = f"# Thanks\nby {FAMILY}\nand others\n"
    reader = Reader(POLICY, Person(dict(WORDS)), (), lambda text: text)
    after = before.replace("others", "many others")
    assert list(reader.file("AUTHORS", after.encode(), before.encode())) == []
    # Half of it in the public line and half in the new one is still found.
    before, after = "# Thanks\nby Karatzo\nx\n", "# Thanks\nby Karatzo\npoulos\n"
    [one] = reader.file("AUTHORS", after.encode(), before.encode())
    assert (one.line, one.how[0]) == (2, "two-lines")


# ---------- the message ----------


@pytest.mark.parametrize(
    ("message", "leaves"),
    [
        ("fix: typo", "fix: typo\n"),
        ("Docs: μία γραμμή\n\nSigned-off-by: B <b@example.org>", "Docs: μία γραμμή\n"),
        ("Ένα\n\nΓιατί.\n\nHarness-Change: x", "Ένα\n\nΓιατί.\n"),
        ("λέξη " * 20 + "τέλος", "λέξη " * 14 + "…\n\n" + "λέξη " * 20 + "τέλος\n"),
    ],
)
def test_a_title_leaves_as_it_was_written(message: str, leaves: str) -> None:
    """`fix: typo` was taken for a line at the end like `Signed-off-by: …`, and became "a change
    without a name". Of a title over 72 letters the rest was lost."""
    assert message_for(message) == leaves.replace(" …", "…")


# ---------- the command, with git and the kernel ----------


@pytest.fixture
def place(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Place]:
    settings = tmp_path / "gitconfig"
    mail = "4711223+karatzdev@" + "users.noreply.github.com"
    settings.write_text(f'[user]\nname = "Jörg Kärntenbauer"\nemail = "{mail}"\n', encoding="utf-8")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(settings))
    yield from a_place(tmp_path_factory, tmp_path, monkeypatch)


def asked(place: Place, to: str, *names: str, **env: str) -> tuple[int, Json]:
    where = ["--app-home", str(place.home), "--checkout", str(place.repo.root)]
    more = ["--to", str(place.bench.folder / to), *names, *SIGN, *where]
    done = subprocess.run(
        [sys.executable, "-m", "harness_evolve", "overlay", "export", *more],
        cwd=PROJECT, capture_output=True, text=True, check=False, env={**os.environ, **env},
    )  # fmt: skip
    print(done.stdout, done.stderr)
    return done.returncode, json.loads(done.stdout)


def test_what_git_says_of_the_person_is_looked_for_in_its_other_forms(place: Place) -> None:
    """The account in the address that GitHub gives, and a name without the letter `ä`."""
    place.repo.commit({"docs/a.md": "https://github.com/karatzdev/tool\n"}, "Ένα")
    code, told = asked(place, "a")
    assert (code, [one["kind"] for one in told["more"]["found"]]) == (1, ["your mail address"])
    place.repo.git.ask("reset", "-q", "--hard", "HEAD^")
    place.repo.commit({"docs/a.md": "by Joerg Kaerntenbauer\n"}, "Ένα")
    code, told = asked(place, "b")
    assert (code, [one["kind"] for one in told["more"]["found"]]) == (1, ["your full name"])


def test_what_stood_there_before_the_overlay_leaves_only_when_it_is_public(place: Place) -> None:
    """`overlay begin` without a release takes the commit of now for one. When that is a commit of
    the person, a line beside a change and a file that goes left with the patch, unread."""
    repo = place.repo
    # The same as if they had begun on a commit of their own: no tag and no other branch holds it.
    repo.git.ask("switch", "-q", "--detach")
    private = {"docs/a.md": "ένα\nby karatzdev\nτρία\n", "docs/diary.md": "του karatzdev\n"}
    base = repo.commit(private, "Δικό μου")
    repo.git.ask("update-ref", "refs/heads/overlay", base)
    repo.git.ask("symbolic-ref", "HEAD", "refs/heads/overlay")
    repo.git.ask("update-ref", BASE, base)
    repo.commit({"docs/a.md": "ένα\nby karatzdev\nΤΡΙΑ\n", "docs/diary.md": None}, "Δύο")
    code, told = asked(place, "a")
    found = {(one["path"], one["line"], one["kind"]) for one in told["more"]["found"]}
    kind = "from before your changes: your mail address"
    assert (code, found) == (1, {("docs/a.md", 2, kind), ("docs/diary.md", 1, kind)})
    # As soon as somebody else has it, it is no secret.
    repo.git.ask("update-ref", "refs/remotes/origin/main", base)
    code, told = asked(place, "b")
    assert (code, told["notes"]) == (0, [])


def test_the_titles_of_notes_stand_in_no_list_of_processes(place: Place, tmp_path: Path) -> None:
    """Everybody at this computer can read the words of a command, also of a hidden note."""
    title = "Τι μου είπε ο γείτονας χθες"
    note = place.home / "memory/notes/a.md"
    note.parent.mkdir(parents=True, exist_ok=True)
    note.write_text(f"---\ntitle: {title}\n---\nx\n", encoding="utf-8")
    place.repo.commit({"docs/a.md": f"{title}\n"}, "Ένα")
    seen = tmp_path / "seen"
    watcher = subprocess.Popen(
        [
            "/bin/bash",
            "-c",
            f'while :; do /bin/ps -axo command= | grep "git .* grep" ; done > "{seen}"',
        ]
    )
    try:
        code, told = asked(place, "a")
    finally:
        watcher.terminate()
        watcher.wait()
    assert (code, told["more"]["found"][0]["kind"]) == (1, "your title of a note")
    assert "γείτονας" not in seen.read_text(encoding="utf-8", errors="replace")


def test_a_short_title_with_a_colon_comes_through_to_whoever_applies_it(place: Place) -> None:
    place.repo.commit({"docs/a.md": "x\n"}, "docs: μία γραμμή")
    code, told = asked(place, "a")
    assert (code, told["commits"][0]["title"]) == (0, "docs: μία γραμμή")
    into = place.bench.folder / "somebody"
    place.public.git.ask("clone", "-q", "--no-hardlinks", str(place.public.root), str(into))
    who = {"GIT_COMMITTER_NAME": "x", "GIT_COMMITTER_EMAIL": "x@example.org"}
    script = "\n".join(["set -e", *told["commands"]])
    subprocess.run(["/bin/bash", "-c", script], cwd=into, env={**os.environ, **who}, check=True)
    assert Repo(into).git.line("log", "-1", "--format=%s") == "docs: μία γραμμή"


def test_a_repository_inside_of_a_change_is_named(place: Place) -> None:
    """It said "the repository has not every file of the base" and nothing else."""
    inner = Repo.made(place.bench.folder / "inner", {"a.md": "x\n"}).git.commit()
    git = place.repo.git
    git.ask("update-index", "--add", "--cacheinfo", f"160000,{inner},vendor/inner")
    git.ask("commit", "-q", "-m", "Ένα")
    (place.repo.root / "vendor/inner").mkdir(parents=True)
    code, told = asked(place, "a")
    [one] = told["more"]["found"]
    assert (code, one["path"], one["rule"]) == (1, "vendor/inner", "unreadable")
