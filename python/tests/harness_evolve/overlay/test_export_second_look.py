"""What the second look at the export has found (plan §10.8 "Where the PR goes", gate M5: "seeded
personal data never reaches a public bundle"). Every test here was red on b0048ef2 and is green
since the repair. What a test says about the program is what was wrong THEN; "Repair:" is what the
second look proposed, and the code may do it in another way that the test allows as well."""

from __future__ import annotations

import base64
import json
import os
import re
import struct
import subprocess
import sys
import urllib.parse
import zipfile
import zlib
from collections.abc import Callable, Iterator
from io import BytesIO
from pathlib import Path

import pytest
from harness_dev.owner_words import FULL_NAME
from harness_evolve.overlay.commits import history
from harness_evolve.overlay.export import Leaving, export
from harness_evolve.overlay.export.look import Found, Reader
from harness_evolve.overlay.export.person import LISTED, MAIL, Person
from harness_evolve.overlay.refusals import Refused
from scan_private import Policy
from tests.harness_evolve.overlay.overlay_support import Repo, typed
from tests.harness_evolve.overlay.place import Place, a_place
from tests.harness_protocol.client_support import REPO_ROOT as PROJECT

# Nobody here is called like this.
LONG, LATIN = "Θρασύβουλος Καρατζόπουλος", "Thrasyvoulos Karatzopoulos"
FAMILY = "Καρατζόπουλος"
SHORT = "Στέλιος Ράπτης"
DOUBLE = "Μαρία Καρατζοπούλου-Ράπτη"
ADDRESS = "th.karatzopoulos@" + "dokimes.invalid"
SIGN = ("--name", "A. Contributor", "--mail", "contributor@example.org")
POLICY = Policy.load(PROJECT / "policy/private-scan.toml")


def found(data: str | bytes, *names: str, path: str = "docs/x.txt") -> list[Found]:
    """stands in: the kernel, which alone knows the stored secrets, as in `test_forms.py`."""
    words = dict.fromkeys(names or (LONG,), FULL_NAME) | {ADDRESS: MAIL}
    reader = Reader(POLICY, Person(words), (), lambda text: text)
    whole = data if isinstance(data, bytes) else data.encode()
    return [*reader.name(path), *reader.file(path, whole)]


def b64(data: bytes | str) -> str:
    return base64.b64encode(data if isinstance(data, bytes) else data.encode()).decode()


# ---------- the name itself ----------


@pytest.mark.parametrize(
    "text",
    [
        "το αρχείο του Στέλιου Ράπτη",
        "το αρχείο του κ. Ράπτη",
        "ρώτησε τον Στέλιο Ράπτη",
        "Στέλιε Ράπτη, γεια",
        "ΤΟΥ ΣΤΕΛΙΟΥ ΡΑΠΤΗ",
        "Steliou Rapti",
        "Stelios Rapths",
    ],
)
def test_a_name_with_a_short_stem_is_found_in_every_case(text: str) -> None:
    """`with_endings` gives up below six letters, so most Greek names are found in the nominative
    only. Repair: below six letters the Greek endings by name (-ης/-η, -ας/-α, -ος/-ου/-ο/-ε) and
    not any three letters; `h` for `η` in `sound`. Over the 4410 files of this checkout 12 usual
    names gave two hits, and both were the name."""
    assert found(text, SHORT)


@pytest.mark.parametrize("text", ["η Μαρία Καρατζοπούλου", "της κ. Καρατζοπούλου"])
def test_half_of_a_double_name_is_found(text: str) -> None:
    """`forms_of` takes the first and the last part, and nobody looks for the one between them.
    Repair: every part behind the first one is a family name."""
    assert found(text, DOUBLE)


@pytest.mark.parametrize(
    ("path", "text"),
    [
        ("docs/karatzopoulos2026.txt", "x"),
        ("docs/x.md", "github.com/karatzopoulos85/x"),
        ("src/x.py", "class KaratzopoulosClient: ..."),
        ("src/x.py", "myKaratzopoulosBackup = 1"),
    ],
)
def test_a_name_that_is_glued_to_something_is_found(path: str, text: str) -> None:
    """A digit or a capital letter beside the name counts as a part of it. Repair: one more form of
    a line, with a space between letters and digits and before a capital in the middle of a word."""
    assert found(text, path=path)


@pytest.mark.parametrize("text", ["ο Καρατζόπουλος", "του Θρασύβουλου Καρατζόπουλου"])
def test_the_own_name_in_the_own_list_takes_nothing_away(text: str) -> None:
    """The list replaces the kind of the word (`found |= dict.fromkeys(words, LISTED)`), and then
    the family name alone and the other cases are not looked for any more. Repair: a word keeps the
    kind that finds more (`setdefault`)."""
    names = {LONG: FULL_NAME} | dict.fromkeys([LONG], LISTED)
    as_it_is_made = Reader(POLICY, Person(names), (), lambda text: text)
    assert found(text)
    assert list(as_it_is_made.file("docs/x.md", text.encode()))


# ---------- a text ----------


@pytest.mark.parametrize("letters", ["cp1253", "iso8859-7", "cp737", "mac-greek"])
def test_a_text_in_an_old_encoding_is_read_or_counted(letters: str) -> None:
    """`decode_text` makes `\\ufffd` of every Greek letter when there is no NUL, and nobody looks at
    the bytes. Repair: a text with `\\ufffd` in it goes through `_binary` too, and `_ENCODINGS` gets
    cp737 and mac-greek; or it counts as unreadable."""
    assert found(f"όνομα;πόλη\n{LONG};Βόλος\n".encode(letters))


def one_long_line(last: str) -> str:
    said = subprocess.run(
        ["git", "grep", "-hoE", "[A-Za-z_][A-Za-z0-9_]{10,}", "--", "packages/", "python/"],
        cwd=PROJECT, capture_output=True, text=True, check=True,
    ).stdout  # fmt: skip
    return json.dumps([*list(dict.fromkeys(said.split()))[:1500], last], separators=(",", ":"))


@pytest.mark.parametrize(
    "last", [b64(f"από {LONG}"), urllib.parse.quote(LONG), LONG], ids=["base64", "%", "escapes"]
)
def test_a_long_line_is_read_to_its_end(last: str) -> None:
    """`forms_of` returns at 200 forms and drops the whole round, so in one line of JSON of 25 KB
    nothing but the plain text is read, and nobody hears of it. Repair: hand out each form when it
    is found, look at the pieces of base64 beside the forms of the line, and count a line at the
    limit as unreadable."""
    assert found(one_long_line(last), path="tests/recorded.json")


@pytest.mark.parametrize(
    "text",
    [
        json.dumps({"body": json.dumps({"by": LONG})}),
        json.dumps({"by": repr(LONG.encode())}),
        "=CE=9F =CE=9A=CE=B1=CF=81=CE=B1=CF=84=CE=B6=CF=8C=CF=80=\n=CE=BF=CF=85=CE=BB=CE=BF=CF=82",
        "<p>Καρατζό<b>πουλος</b></p>",
        r"{\rtf1\ansi " + "".join(f"\\u{ord(one)} " for one in FAMILY) + "}",
        "host = " + FAMILY.lower().encode("idna").decode() + ".gr",
    ],
    ids=["JSON in JSON", "bytes in JSON", "a mail", "a tag in it", "RTF", "punycode"],
)
def test_a_text_that_a_program_has_written_is_read(text: str) -> None:
    """Repair, in this order: `\\\\` in `_ESCAPE` (a recorded call has JSON in JSON); `=` in
    `_LINE_END` (every line of a mail ends with it); one more form of a line without `<…>`;
    `\\uN ` of RTF; `xn--` with the codec `punycode`."""
    assert found(text)


def test_a_block_of_base64_with_a_short_last_line_is_read() -> None:
    """`_BLOCK` wants 16 letters on every line, so the last one is often missing, and `_readable`
    refuses the whole block when that cuts a letter in two. Repair: a shorter last line belongs to
    the block, and up to three bytes at either end may be broken."""
    missed = []
    for before in range(200):
        said = b64("Γεια σου " + "αb" * before + f" {LONG} και άλλα")
        lines = [said[at : at + 76] for at in range(0, len(said), 76)]
        if len(lines[-1]) < 16 and not found("\n" + "\n".join(lines) + "\n"):
            missed.append(before)
    assert missed == []


# ---------- a file ----------


def docx() -> bytes:
    text = "".join(
        f'<w:r w:rsidR="00A7"><w:t>{part}</w:t></w:r>' for part in ("ο Καρατζό", "πουλος")
    )
    held = BytesIO()
    with zipfile.ZipFile(held, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", f"<w:p>{text}</w:p>")
    return held.getvalue()


def bplist() -> bytes:
    import plistlib

    return plistlib.dumps({"by": LONG}, fmt=plistlib.FMT_BINARY)


def certificate() -> bytes:
    """What `mkcert` writes into the certificate for a computer: account@computer (full name)."""
    head = bytes(
        [0x30, 0x82, 3, 0x30, 0x30, 0x82, 2, 0x18, 2, 9, 0, 0x90, 0xFF, 0xFE, 0x81, 0x80, 0]
    )
    der = head * 3 + b"\x0c\x2ethras@box (" + LATIN.encode() + b")" + head[::-1] * 9
    said = b64(der)
    lines = "\n".join(said[at : at + 64] for at in range(0, len(said), 64))
    return f"-----BEGIN CERTIFICATE-----\n{lines}\n-----END CERTIFICATE-----\n".encode()


def woff() -> bytes:
    """The table of a font that says who has made it, packed as every program packs it."""
    held = [one.encode("utf-16-be") for one in (LONG, LATIN, f"Designed by {LATIN}")]
    at, records = 0, b""
    for number, one in enumerate(held):
        records += struct.pack(">HHHHHH", 3, 1, 0x409, 8 + number, len(one), at)
        at += len(one)
    table = struct.pack(">HHH", 0, len(held), 6 + 12 * len(held)) + records + b"".join(held)
    packed = zlib.compress(table, 9)
    sizes = (64 + len(packed), 1, 0, 28 + len(table), 1, 0, 0, 0, 0, 0, 0)
    head = struct.pack(">4sIIHHIHHIIIII", b"wOFF", 0x00010000, *sizes)
    return head + struct.pack(">4sIIII", b"name", 64, len(packed), len(table), 0) + packed


def small_pdf() -> bytes:
    for number in range(300):
        text = (
            f"BT /F1 12 Tf 72 720 Td ({LATIN} wrote this letter number {number} to somebody) Tj ET"
        )
        body = zlib.compress(text.encode(), 9)
        if b"\0" not in body:
            break
    head = f"1 0 obj\n<</Length {len(body)}/Filter/FlateDecode>>\nstream\n".encode()
    return b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n" + head + body + b"\nendstream\nendobj\n%%EOF\n"


def jpeg(*more: bytes) -> bytes:
    parts = b"".join(b"\xff" + one[:1] + struct.pack(">H", len(one) + 1) + one[1:] for one in more)
    return b"\xff\xd8" + parts + b"\xff\xda\0\x02" + b"\x11\x22" * 9 + b"\xff\xd9"


XMP = b"\xe1http://ns.adobe.com/xap/1.0/\0"
FILES: dict[str, tuple[str, Callable[[], bytes]]] = {
    # `_READABLE` pieces of `document.xml` keep the tags. Repair: the form of a line without tags.
    "a word of Word in two runs": ("a.docx", docx),
    # Repair: ("utf-16-be", 1) in `_ENCODINGS`; the space between two names glues them together.
    "a list of properties of macOS": ("a.plist", bplist),
    # `_readable` gives up at bytes that are no text. Repair: base64 of 32 bytes and more goes
    # through `_binary`, as a file with the same bytes does.
    "a certificate of mkcert": ("localhost.pem", certificate),
    # `_DENSE` says that a font keeps nothing "except as plain text", and both kinds of WOFF pack
    # the table with the names. Repair: unpack the tables of WOFF, and count WOFF2 as unreadable.
    "a font with the name of its maker": ("a.woff", woff),
    # `decode_text` comes before `_PACKED`, and a small file has no NUL. Repair: `_PACKED` first.
    "a small PDF": ("a.pdf", small_pdf),
    "a small encrypted file": (
        "a.age",
        lambda: b"age-encryption.org/v1\n-> X25519 AAAA\n" + bytes(range(1, 256)),
    ),
    # A link of mermaid.live and a file of draw.io are packed text in base64. Repair: try `zlib`,
    # with and without its head, on every piece of base64 that is no text.
    "a diagram in a link": (
        "a.md",
        lambda: (
            b"https://mermaid.live/edit#pako:"
            + base64.urlsafe_b64encode(zlib.compress(f"graph TD\n A[{LATIN}] --> B".encode(), 9))
        ),
    ),
    # `rfind` takes the last end of a picture, and phones put a second one behind the first.
    # Repair: go on after the first end that stands outside of the pixels.
    "a photo behind a photo": ("a.jpg", lambda: jpeg() + jpeg(XMP + LONG.encode())),
    # Only Exif is asked for the place. Repair: `GPSLatitude` in a text of a picture counts too.
    "the place of a photo in XMP": (
        "a.jpg",
        lambda: jpeg(XMP + b'<rdf:Description exif:GPSLatitude="37,58.9020N"/>'),
    ),
    # `packed_or_picture` does not know it. Repair: ask `_KINDS` and not a list of its own.
    "a webp in a page": (
        "a.html",
        lambda: (
            '<img src="data:image/webp;base64,'
            + b64(b"RIFF\x5a\0\0\0WEBPXMP " + struct.pack("<I", 49) + LONG.encode() + b"\0" * 5)
            + '">'
        ).encode(),
    ),
}


@pytest.mark.parametrize("name", FILES)
def test_a_file_that_keeps_the_name_is_found_or_counted(name: str) -> None:
    path, makes = FILES[name]
    assert found(makes(), path=f"docs/{path}")


# ---------- the command, with git and the kernel ----------


def test_a_message_is_whole_whatever_git_is_told(tmp_path: Path) -> None:
    """With `i18n.commitEncoding` or `i18n.logOutputEncoding` in the repository every Greek message
    leaves as `\ufffd`, and nobody can find a name in it. Repair: `--encoding=UTF-8` in `_between`
    (`commits.py`)."""
    repo = Repo.made(tmp_path / "repo", {"a.md": "ένα\n"})
    base, tip = repo.git.commit(), repo.commit({"a.md": "δύο\n"}, f"Το είπε ο {LONG}")
    repo.git.ask("config", "i18n.logOutputEncoding", "ISO-8859-7")
    [one] = history(repo.root, base, tip)
    assert one.title == f"Το είπε ο {LONG}"


@pytest.fixture
def place(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Place]:
    settings = tmp_path / "gitconfig"
    settings.write_text(f'[user]\nname = "{LONG}"\nemail = "{ADDRESS}"\n', encoding="utf-8")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(settings))
    yield from a_place(tmp_path_factory, tmp_path, monkeypatch)


def asked(place: Place, *words: str) -> subprocess.CompletedProcess[str]:
    where = ["--app-home", str(place.home), "--checkout", str(place.repo.root)]
    return subprocess.run(
        [sys.executable, "-m", "harness_evolve", "overlay", "export", *words, *SIGN, *where],
        cwd=PROJECT, capture_output=True, text=True, check=False,
    )  # fmt: skip


def lists(place: Place, text: str) -> None:
    (place.home / "config/private-words.toml").write_text(text, encoding="utf-8")


def test_a_careful_person_who_lists_their_name_is_not_worse_off(place: Place) -> None:
    """The same as above, from end to end: without the list there is no folder, with it there is."""
    place.repo.commit({"docs/a.md": f"το έγραψε ο {FAMILY}\n"}, "Ένα")
    assert asked(place, "--to", str(place.bench.folder / "a")).returncode == 1
    lists(place, f'version = 1\nwords = ["{LONG}"]\n')
    assert asked(place, "--to", str(place.bench.folder / "b")).returncode == 1


def test_a_project_of_long_ago_is_looked_for_or_named_as_missing(place: Place) -> None:
    """`_projects` reads the 500 newest sessions, which is the largest page of the kernel, and says
    nothing about the others. Repair: a list of folders in the kernel without the limit; until then
    a note when the page is full."""
    folder = place.bench.folder / "Ταβέρνα Πορτοκαλιά"
    folder.mkdir()
    for at, root in enumerate([folder, *[place.repo.root] * 500]):
        session = {"command_id": f"c-{at}", "session_id": f"s-{at}", "project_id": "p-1"}
        place.bench.desk.system.call(
            "ledger.session_create",
            {
                **session,
                "repo_root": str(root),
                "surface": "tui",
                "mode": "ask",
                "model_profile": "x",
            },
        )
    place.repo.commit({"docs/a.md": "για την Ταβέρνα Πορτοκαλιά\n"}, "Ένα")
    done = asked(place, "--to", str(place.bench.folder / "a"))
    assert done.returncode == 1 or json.loads(done.stdout)["notes"]


def test_no_answer_has_the_word_in_it(place: Place) -> None:
    """The titles in `already_there` and in two refusals were never looked at, while the guide says
    "The word itself is never shown". Repair: every title and path of an answer through `shown`."""
    place.repo.git.ask("commit", "-q", "--allow-empty", "-m", f"Το είπε ο {LONG}")
    place.repo.commit({"docs/a.md": "ένα\n"}, "Ένα")
    second = place.repo.commit({"docs/a.md": "δύο\n"}, f"Δύο, για τον {LONG}")
    whole = asked(place, "--to", str(place.bench.folder / "a"))
    alone = asked(place, second, "--to", str(place.bench.folder / "b"))
    for done in (whole, alone):
        assert FAMILY not in done.stdout + done.stderr, done.stdout


def test_the_example_of_the_program_can_be_copied(place: Place) -> None:
    """The example names the path as it is shown, with `•••` or with `:2` in it, and that fits no
    file. Repair: `*` in the place of `•••`, and the path of the file without its line."""
    picture = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 7 + len(LATIN)) + b"tEXt"
    picture += b"Author\0" + LATIN.encode() + bytes(4)
    place.repo.commit({"docs/a.ipynb": json.dumps({"a": b64(picture)}, indent=1)}, "Ένα")
    code, said = typed(place.bench, "overlay", "export", "--all", "--to", "a", *SIGN)
    rule, path = re.findall(r' (?:rule|path) = "([^"]+)"', said)
    assert code == 1, said
    lists(place, f'version = 1\n[[allow]]\nrule = "{rule}"\npath = "{path}"\nreason = "x"\n')
    code, said = typed(place.bench, "overlay", "export", "--all", "--to", "a", *SIGN)
    assert code == 0, said


@pytest.mark.parametrize("setting", ["fix", "error"])
def test_the_command_gives_the_same_files_to_everybody(place: Place, setting: str) -> None:
    """`git am` follows `apply.whitespace` of whoever types it: `fix` gives other files, `error`
    refuses. Repair: `git am --keep-cr --whitespace=nowarn --no-scissors` in both places."""
    place.repo.commit({"docs/a.md": "hard break  \nnext\n", "docs/b.txt": b"a\r\nb\r\n"}, "Ένα")
    folder = place.bench.folder / "a"
    done = asked(place, "--to", str(folder))
    assert done.returncode == 0, done.stdout
    into = place.bench.folder / "somebody"
    place.public.git.ask("clone", "-q", "--no-hardlinks", str(place.public.root), str(into))
    got = Repo(into)
    got.git.ask("config", "apply.whitespace", setting)
    script = "\n".join(["set -e", *json.loads(done.stdout)["commands"]])
    who = {"GIT_COMMITTER_NAME": "x", "GIT_COMMITTER_EMAIL": "x@example.org"}
    ran = subprocess.run(
        ["/bin/bash", "-c", script],
        cwd=into,
        env={**os.environ, **who},
        capture_output=True,
        check=False,
    )
    assert ran.returncode == 0, ran.stderr.decode()
    assert got.git.tree_of("HEAD") == place.repo.git.tree_of("HEAD")


def test_a_folder_of_the_person_in_its_place_is_left_alone(place: Place) -> None:
    """The folder has its last name while it is still looked at, which took 35 s for 6 MB. Whoever
    moves it away and puts another one there loses that one (`remove_tree(place)`). Repair: the
    second look at the hidden folder beside it, and the name as the very last step."""
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    folder = place.bench.folder / "a"
    overlay = place.overlay()

    def tells(step: str) -> None:
        if step == "look again" and folder.exists():
            folder.rename(folder.with_name("sent"))
            folder.mkdir()
            (folder / "diary.txt").write_text("mine", encoding="utf-8")

    # watches: the step before the second look, in which the person moves the folder
    overlay.tells = tells
    try:
        export(overlay, Leaving((), "a", folder.parent, "A", "a@example.org"))
    except (Refused, OSError, ValueError) as problem:
        print(problem)  # what it says is not the question here
    assert (
        not folder.exists() or (folder / "diary.txt").exists() or (folder / "0001.patch").exists()
    )
    assert (folder / "diary.txt").exists() or not folder.with_name("sent").exists()


def test_an_export_that_fails_leaves_no_folder_beside(place: Place) -> None:
    """`.a.1234abcd` stays when the last step fails (somebody has made the folder meanwhile, the
    disk is full, Ctrl-C). Repair: `part` belongs into the `finally` too."""
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    below = place.bench.folder / "έξω"
    below.mkdir()
    overlay = place.overlay()

    def tells(step: str) -> None:
        if step == "look":
            (below / "a").mkdir()
            (below / "a/diary.txt").write_text("mine", encoding="utf-8")

    # watches: the step before the folder is written, in which another program makes it
    overlay.tells = tells
    # What it says is not the question here.
    with pytest.raises((Refused, OSError)):
        export(overlay, Leaving((), "a", below, "A", "a@example.org"))
    assert [one.name for one in below.iterdir()] == ["a"]


def test_a_file_that_the_kernel_cannot_take_is_named(place: Place) -> None:
    """A line of more than 4 MB ends everything with "the call is 6291536 bytes", and an old tar
    with "not valid UTF-8", and nobody learns which file it is. Repair: ask `trust.redact` in pieces
    that overlap, without lone halves of letters, or count that file as unreadable."""
    place.repo.commit({"docs/a.min.js": "var a=1;" * (6 << 17)}, "Μία γραμμή")
    done = asked(place, "--to", str(place.bench.folder / "a"))
    assert done.returncode == 0 or "docs/a.min.js" in done.stdout, done.stdout
