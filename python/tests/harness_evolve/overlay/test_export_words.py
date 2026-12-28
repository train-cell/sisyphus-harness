"""Which names the export finds, and which words it leaves alone (plan §10.8 "Where the PR goes",
gate M5: "seeded personal data never reaches a public bundle"). It stands beside
`test_export_second_look.py`: the neighbours of the cases there, and what must not become a false
alarm. Nobody here is a real person."""

from __future__ import annotations

import base64
import quopri

import pytest
from harness_dev.owner_words import FULL_NAME
from harness_evolve.overlay.export.look import Found, Reader
from harness_evolve.overlay.export.person import LISTED, PROJECT, Allowed, Person, with_words
from scan_private import Policy
from tests.harness_protocol.client_support import REPO_ROOT as PROJECT_ROOT

LONG = "Θρασύβουλος Καρατζόπουλος"
FAMILY = "Καρατζόπουλος"
POLICY = Policy.load(PROJECT_ROOT / "policy/private-scan.toml")


def looked(words: dict[str, str], data: str | bytes, *, path: str = "docs/x.txt") -> list[Found]:
    """stands in: the kernel, which alone knows the stored secrets, as in `test_forms.py`."""
    reader = Reader(POLICY, Person(words), (), lambda text: text)
    whole = data if isinstance(data, bytes) else data.encode()
    return [*reader.name(path), *reader.file(path, whole)]


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("Στέλιος Ράπτης", "Στέλιος Ν. Ράπτης"),
        ("Στέλιος Ράπτης", "Rapti-Stelio"),
        ("Νίκος Ζέρβας", "του Ζέρβα"),
        ("Νίκος Βλάχος", "τον κ. Βλάχο"),
        ("Χρήστος Βέης", "ο Χ. Βέης"),
        ("Χρήστος Βέης", "Xrhstos Behs"),
        ("Θανάσης Νικηφόρου", "8anashs Nikhforoy"),
        ("Καρατζόπουλος Θρασύβουλος", "το είπε ο Καρατζόπουλος"),
        ("Jürgen Müller", "von Herrn Müller"),
    ],
)
def test_short_names_and_names_on_a_latin_keyboard_are_found(name: str, text: str) -> None:
    assert [one.kind for one in looked({name: FULL_NAME}, text)] == ["your full name"]


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("Νίκος Μακρής", "ένα μακρύ όνομα"),
        ("Χρήστος Βέης", "veis"),
        ("Maria Costa", "ο Κώστας και η Μαρία"),
        ("Στέλιος Ράπτης", "raptiles and rapture"),
        ("Μαρία Πέτρου", "ο Πέτρος"),
    ],
)
def test_a_word_that_is_only_like_a_name_is_left_alone(name: str, text: str) -> None:
    """`του Μακρή` sounds like `μακρύ`. Whoever has such a name still has to be able to export."""
    assert looked({name: FULL_NAME}, text) == []


def test_the_name_of_an_account_in_another_word_is_no_finding() -> None:
    """Many accounts are called like their owner, and `MariaDB` belongs to nobody."""
    assert looked({"maria": "login name"}, "MariaDB and mariachi") == []
    [one] = looked({"maria": "login name"}, "scp x maria@box:")
    assert one.kind == "your login name"


@pytest.mark.parametrize("own", [LONG, LONG.upper(), "Thrasyvoulos Karatzopoulos"])
def test_the_own_list_adds_and_takes_nothing_away(own: str) -> None:
    words = with_words({LONG: FULL_NAME}, [(own, LISTED)])
    assert "your full name" in {one.kind for one in looked(words, f"ο {FAMILY}")}


@pytest.mark.parametrize(
    ("word", "kind", "text"),
    [
        ("Νίκος Βλάχος", LISTED, "το σπίτι του Νίκου Βλάχου"),
        (LONG, LISTED, "του Καρατζόπουλου"),
        ("Ταβέρνα Πορτοκαλιά", LISTED, "ο κατάλογος της Πορτοκαλιάς Ταβέρνας"),
        ("Ταβέρνα Πορτοκαλιά", PROJECT, "ο κατάλογος της Ταβέρνας Πορτοκαλιάς"),
    ],
)
def test_words_of_the_list_and_projects_are_found_in_every_case(
    word: str, kind: str, text: str
) -> None:
    assert looked({word: kind}, text)


@pytest.mark.parametrize(
    ("word", "text"),
    [("Magazi Online", "an online shop"), ("Ταβέρνα Πορτοκαλιά", "μια πορτοκαλιά γάτα")],
)
def test_half_of_a_listed_name_that_is_no_person_is_left_alone(word: str, text: str) -> None:
    assert looked({word: LISTED}, text) == []


def test_an_attachment_is_read_wherever_the_name_stands() -> None:
    """A mail cuts its lines at 76 letters, in the middle of a name and of a letter."""
    missed = []
    for before in range(200):
        text = "Γεια σου " + "αb?>" * before + f" {LONG} και άλλα"
        said = base64.b64encode(text.encode()).decode()
        lines = "\n".join(said[at : at + 76] for at in range(0, len(said), 76))
        if not looked({LONG: FULL_NAME}, f"\n{lines}\n"):
            missed.append((before, "base64"))
        if not looked({LONG: FULL_NAME}, quopri.encodestring(f"{text}\n".encode())):
            missed.append((before, "quoted-printable"))
    assert missed == []


def test_what_is_wrapped_too_often_counts_as_found() -> None:
    """There is an end to what is read of one line, and it is never a silent one."""
    # A program that passes an address on writes `%` as `%25`, each time once more.
    for times, is_read in ((20, True), (3000, False)):
        said = "%" + "25" * times + "41 " + "x"
        kinds = [one.kind for one in looked({LONG: FULL_NAME}, said)]
        assert kinds == ([] if is_read else ["it is written in too many ways"])


def test_an_exception_can_be_for_one_kind_alone() -> None:
    """Whose account is called like a first name lets that one out, and keeps the full name in."""
    words = {"stelios": "login name", "Στέλιος Ράπτης": FULL_NAME}
    allow = (Allowed("owner-data", "*", "my account is a first name", kind="your login name"),)
    reader = Reader(POLICY, Person(words), allow, lambda text: text)
    [one] = reader.file("docs/a.md", b"ssh stelios@box\n")
    assert one.allowed == "my account is a first name"
    kept = [one for one in reader.file("docs/b.md", "Στέλιος Ράπτης\n".encode())]
    assert [one.allowed for one in kept if one.kind == "your full name"] == [None]
