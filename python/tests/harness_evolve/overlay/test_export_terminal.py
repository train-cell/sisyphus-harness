"""`overlay export` as a person types it (plan §10.8, H12): the command line of a copy of the
program, in both languages. What the engine finds is tried in `test_export.py`. Here a person has to
understand it, and nothing of theirs may stand on the screen."""

from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
from collections.abc import Iterator

import pytest
from tests.harness_evolve.core.core_bench import CoreBench, a_core_bench
from tests.harness_evolve.overlay.overlay_support import REPO, Repo, an_installation, ran, typed
from tests.harness_protocol.client_support import keep_secrets

GREEK, ENGLISH = "el_GR.UTF-8", "en_US.UTF-8"
NAME, MAIL = "Γιάννης Παπαδόπουλος", "giannis@" + "acme-labs.gr"
SIGN = ("--name", "A. Contributor", "--mail", "contributor@example.org")
DRIVER = REPO / "packages/cli/test/tui/support/pseudo-terminal.py"


@pytest.fixture(scope="module")
def bench(tmp_path_factory: pytest.TempPathFactory) -> Iterator[CoreBench]:
    """Two changes of a person on their overlay, and nothing private in them."""
    settings = tmp_path_factory.mktemp("git") / "config"
    settings.write_text(f'[user]\nname = "{NAME}"\nemail = "{MAIL}"\n', encoding="utf-8")
    with pytest.MonkeyPatch.context() as monkeypatch:
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(settings))
        made = an_installation(tmp_path_factory)
        for bench in a_core_bench(made, tmp_path_factory.mktemp("author"), monkeypatch):
            keep_secrets(bench.desk.home)
            assert typed(bench, "overlay", "begin", "--yes")[0] == 0
            repo = Repo(bench.checkout.root)
            repo.commit({"docs/νέο.md": "νέο\n"}, "Ένα νέο αρχείο")
            repo.commit({"docs/δεύτερο.md": "δεύτερο\n"}, "Και ένα δεύτερο")
            yield bench


def export(bench: CoreBench, *words: str, language: str = GREEK) -> tuple[int, str]:
    code, said = typed(bench, "overlay", "export", *words, language=language)
    for word in ("Παπαδ", "Papad", "acme-labs"):
        assert word.casefold() not in said.casefold()
    return code, said


@pytest.mark.parametrize(
    ("language", "sentences"),
    [
        (GREEK, ("Τίποτα δεν στάλθηκε", "Θα το βλέπουν όλοι", "Ένα νέο αρχείο")),
        (ENGLISH, ("Nothing was sent", "everybody will read it", "Ένα νέο αρχείο")),
    ],
)
def test_the_person_reads_what_is_in_the_folder_and_how_to_send_it(
    bench: CoreBench, language: str, sentences: tuple[str, ...]
) -> None:
    folder = bench.folder / f"έξω {language}"
    code, said = export(bench, "--all", "--to", folder.name, *SIGN, language=language)
    assert code == 0, said
    for sentence in (*sentences, "A. Contributor <contributor@example.org>"):
        assert sentence in said, said
    # The commands are whole, so that they can be copied, also with a space in the folder's name.
    assert "git switch --create from-overlay " in said
    assert f"git am --keep-cr '{folder.resolve()}'/*.patch" in said
    assert sorted(one.name for one in folder.iterdir()) == [
        "0001.patch",
        "0002.patch",
        "READ-ME.md",
    ]


def test_one_change_can_leave_alone_and_a_program_reads_it(bench: CoreBench) -> None:
    commit = Repo(bench.checkout.root).git.commit()
    words = ("overlay", "export", "--json", "--to", "μία", *SIGN, "--", commit[:10])
    done = ran(bench, *words, language=GREEK)
    assert done.returncode == 0, done.stderr
    told = json.loads(done.stdout)
    assert [one["title"] for one in told["commits"]] == ["Και ένα δεύτερο"]
    assert told["files"] == ["0001.patch", "READ-ME.md"]


@pytest.mark.parametrize(
    ("words", "code", "greek", "english"),
    [
        # Everything leaves only when somebody says so.
        (("--to", "x", *SIGN), 2, "--all", "--all"),
        (("--all", "--to", "x", *SIGN, "--", "cand-x"), 2, "--all", "--all"),
        (("--all", *SIGN), 2, "--to", "--to"),
        (("--to", "x", *SIGN, "--", "cand-x"), 2, "δεν είναι στο overlay", "is not in the overlay"),
        (("--all", "--to", "x/y", *SIGN), 2, "Δεν υπάρχει ο φάκελος", "there is no folder"),
        (
            ("--all", "--to", "x", "--name", "a <b>", "--mail", "a@example.org"),
            2,
            "--name",
            "--name",
        ),
        (("--all", "--to", "x", "--name", "a", "--mail", "a"), 2, "--mail", "--mail"),
        # Nobody sits here who could be asked, and the address of git is never taken without a word.
        (("--all", "--to", "x"), 3, "--name", "--name"),
        (("--all", "--to", "x", "--name", "a"), 3, "--mail", "--mail"),
    ],
)
def test_a_wish_that_cannot_be_done_leaves_no_folder(
    bench: CoreBench, words: tuple[str, ...], code: int, greek: str, english: str
) -> None:
    for language, sentence in ((GREEK, greek), (ENGLISH, english)):
        found, said = export(bench, *words, language=language)
        assert (found, sentence in said) == (code, True), said
    assert not (bench.folder / "x").exists()


def test_at_a_terminal_it_asks_for_the_name_and_the_address(bench: CoreBench) -> None:
    folder = bench.folder / "ρωτά"
    code, said = _at_terminal(
        bench,
        ("--all", "--to", folder.name),
        ("Με ποιο όνομα", "A. Contributor"),
        ("Με ποια διεύθυνση", "contributor@example.org"),
    )
    assert code == 0, said
    # It says before the question what the answer means, and that git knows another one.
    assert "Θα το βλέπουν όλοι" in said.split("Με ποιο όνομα")[0]
    head = (folder / "0001.patch").read_text(encoding="utf-8")
    assert 'From: "A. Contributor" <contributor@example.org>\n' in head
    # Without an answer nothing leaves.
    code, said = _at_terminal(bench, ("--all", "--to", "κενό"), ("Με ποιο όνομα", ""))
    assert (code, (bench.folder / "κενό").exists()) == (2, False), said


def test_what_may_not_leave_is_named_with_its_place_and_the_way_on(bench: CoreBench) -> None:
    repo, listed = Repo(bench.checkout.root), bench.desk.home / "config/private-words.toml"
    before = repo.git.commit()
    repo.commit(
        {
            "docs/ποιος.md": "ένα\nτο έγραψε ο Yiannis Papadopulos\n",
            "docs/πού.md": "στο giannis%40" + "acme-labs.gr\n",
            "docs/c.7z": b"7z\xbc\xaf\x27\x1c" + bytes(range(40)),
        },
        "Με το όνομά μου",
    )
    try:
        for language, sentences in (
            (
                GREEK,
                (
                    "Δεν γράφτηκε τίποτα",
                    "docs/ποιος.md:2",
                    "το ονοματεπώνυμό σου",
                    "με άλλη ορθογραφία",
                    "docs/πού.md:1",
                    "docs/c.7z",
                    "δεν μπορεί να διαβαστεί",
                    "με το παλιότερο commit",
                ),
            ),
            (
                ENGLISH,
                (
                    "nothing was written",
                    "docs/ποιος.md:2",
                    "your full name",
                    "in another spelling",
                    "docs/πού.md:1",
                    "docs/c.7z",
                    "a 7z archive",
                    "with the earlier one",
                ),
            ),
        ):
            code, said = export(bench, "--all", "--to", "x", *SIGN, language=language)
            assert code == 1, said
            for sentence in (*sentences, "owner-data", "[[allow]]", listed.name):
                assert sentence in said, (sentence, said)
        assert not (bench.folder / "x").exists()

        # The person lets them out, with a reason, and reads that again.
        rules = "\n".join(
            f'[[allow]]\nrule = "{rule}"\npath = "docs/*"\nreason = "είναι του βιβλίου"'
            for rule in ("owner-data", "unreadable", "email")
        )
        listed.write_text(f"version = 1\n{rules}\n", encoding="utf-8")
        code, said = export(bench, "--all", "--to", "επιτρέπεται", *SIGN)
        assert code == 0, said
        assert "docs/ποιος.md:2" in said
        assert "είναι του βιβλίου" in said
    finally:
        listed.unlink(missing_ok=True)
        repo.git.ask("reset", "-q", "--hard", before)


def _at_terminal(
    bench: CoreBench, words: tuple[str, ...], *answers: tuple[str, str]
) -> tuple[int, str]:
    """A person at a real pseudo terminal, who answers each question when it stands there."""
    root = bench.checkout.root
    program = [str(root / ".venv/bin/node"), str(root / "packages/cli/src/bin.ts")]
    env = {name: value for name, value in os.environ.items() if name != "CI"}
    env |= {"APP_HOME": str(bench.desk.home), "LANG": GREEK, "LC_ALL": "", "TERM": "xterm"}
    env["NO_COLOR"] = "1"
    with subprocess.Popen(
        [sys.executable, str(DRIVER), "200", "50", *program, "overlay", "export", *words],
        cwd=bench.folder,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as driver:
        assert driver.stdin is not None and driver.stdout is not None and driver.stderr is not None
        said = b""
        for question, answer in answers:
            while question.encode() not in said:
                piece = os.read(driver.stdout.fileno(), 65536)
                assert piece, said.decode("utf-8", "replace")
                said += piece
            typed_in = base64.b64encode(f"{answer}\r".encode()).decode()
            driver.stdin.write(json.dumps({"type": typed_in}).encode() + b"\n")
            driver.stdin.flush()
        said += driver.stdout.read()
        ended = json.loads(driver.stderr.read().decode().strip().splitlines()[-1])
    return int(ended["code"]), " ".join(said.decode("utf-8", "replace").split())
