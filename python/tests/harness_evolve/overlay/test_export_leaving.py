"""How the folder of an export comes to its place, and what the answer says (plan §10.8 "Where the
PR goes", §16.2). The command, git, the kernel and the files are real. The person is made up."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.overlay.export import Leaving, export
from harness_evolve.overlay.refusals import Refused
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import Repo, typed
from tests.harness_evolve.overlay.place import Place, a_place
from tests.harness_protocol.client_support import REPO_ROOT as PROJECT

NAME, FAMILY = "Θρασύβουλος Καρατζόπουλος", "Καρατζόπουλος"
ADDRESS = "th.karatzopoulos@" + "dokimes.invalid"
SIGN = ("--name", "A. Contributor", "--mail", "contributor@example.org")


@pytest.fixture
def place(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Place]:
    settings = tmp_path / "gitconfig"
    settings.write_text(f'[user]\nname = "{NAME}"\nemail = "{ADDRESS}"\n', encoding="utf-8")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(settings))
    yield from a_place(tmp_path_factory, tmp_path, monkeypatch)


def words(place: Place, *more: str) -> list[str]:
    where = ["--app-home", str(place.home), "--checkout", str(place.repo.root)]
    return [sys.executable, "-m", "harness_evolve", "overlay", "export", *more, *SIGN, *where]


def asked(place: Place, *more: str) -> tuple[int, Json]:
    done = subprocess.run(
        words(place, *more), cwd=PROJECT, capture_output=True, text=True, check=False
    )
    assert FAMILY not in done.stdout + done.stderr
    return done.returncode, json.loads(done.stdout)


def killed_while_it_writes(place: Place, to: Path) -> Path:
    """The hidden folder that it leaves."""
    given = [str(place.repo.root), str(place.home), str(to)]
    done = subprocess.run(
        [sys.executable, "-m", "tests.harness_evolve.overlay.killed_export", "write", *given],
        cwd=PROJECT / "python",
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == -signal.SIGKILL, done.stderr
    [left] = to.parent.glob(".*")
    assert not to.exists()
    return left


def test_the_next_export_clears_away_what_a_killed_one_has_left(place: Place) -> None:
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    below = place.bench.folder / "έξω"
    below.mkdir()
    killed_while_it_writes(place, below / "a")
    code, told = asked(place, "--to", str(below / "a"))
    assert code == 0, told
    assert [one.name for one in below.iterdir()] == ["a"]
    assert not (place.home / "state/exports").exists()


def test_a_folder_that_only_has_the_same_name_is_not_cleared_away(place: Place) -> None:
    """It is known by its number on the disk. Somebody has moved ours away and made their own."""
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    below = place.bench.folder / "έξω"
    below.mkdir()
    left = killed_while_it_writes(place, below / "a")
    left.rename(below / "moved")
    left.mkdir()
    (left / "diary.txt").write_text("mine", encoding="utf-8")
    assert asked(place, "--to", str(below / "a"))[0] == 0
    assert (left / "diary.txt").read_text(encoding="utf-8") == "mine"


def test_one_more_patch_in_the_folder_is_seen(place: Place) -> None:
    """The order in which `git am` reads them would give another state."""
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    below = place.bench.folder / "έξω"
    below.mkdir()

    def tells(step: str) -> None:
        if step == "look again":
            patch = below / "a/0001.patch"
            patch.with_name("0002.patch").write_bytes(patch.read_bytes())

    overlay = place.overlay()
    # watches: the step before the second look, in which somebody else changes the folder
    overlay.tells = tells
    with pytest.raises(Refused) as said:
        export(overlay, Leaving((), "a", below, "A", "a@example.org"))
    assert said.value.code == "ERR_RECONCILE_EXPORT_READ"
    assert list(below.iterdir()) == []


def test_nothing_is_written_at_the_place_when_something_is_found(place: Place) -> None:
    """The place can be a folder that goes to another computer by itself. What is found may not
    stand there for a moment, and that it is taken away afterwards is not enough."""
    place.repo.commit({"docs/a.md": f"{FAMILY}\n"}, "Ένα")
    below, steps = place.bench.folder / "έξω", list[str]()
    below.mkdir()
    overlay = place.overlay()
    # watches: the steps, of which "write" is the first at the place
    overlay.tells = steps.append
    with pytest.raises(Refused) as said:
        export(overlay, Leaving((), "a", below, "A", "a@example.org"))
    assert said.value.code == "ERR_PRIVATE_FOUND"
    assert "look" in steps
    assert "write" not in steps


def test_a_message_that_somebody_changes_meanwhile_is_read_again(place: Place) -> None:
    """The files are compared with the commits, and the words of a message are not: only the second
    look finds what has come into one."""
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    below = place.bench.folder / "έξω"
    below.mkdir()

    def tells(step: str) -> None:
        if step == "look again":
            patch = below / "a/0001.patch"
            old = patch.read_bytes()
            patch.write_bytes(
                old.replace(b"\ndiff --git ", f"\n{FAMILY}\n\ndiff --git ".encode(), 1)
            )
            assert patch.read_bytes() != old

    overlay = place.overlay()
    # watches: the step before the second look, in which an editor adds a line to the message
    overlay.tells = tells
    with pytest.raises(Refused) as said:
        export(overlay, Leaving((), "a", below, "A", "a@example.org"))
    assert said.value.code == "ERR_PRIVATE_FOUND"
    assert list(below.iterdir()) == []


def test_a_folder_that_was_moved_away_is_not_followed_and_the_new_one_stays(place: Place) -> None:
    """Somebody takes the folder while it is looked at, and it turns out that it may not leave."""
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    below = place.bench.folder / "έξω"
    below.mkdir()

    def tells(step: str) -> None:
        if step == "look again":
            (below / "a").rename(below / "taken")
            (below / "a").mkdir()
            (below / "a/diary.txt").write_text(FAMILY, encoding="utf-8")

    overlay = place.overlay()
    # watches: the step before the second look, in which the person moves the folder
    overlay.tells = tells
    with pytest.raises(Refused):
        export(overlay, Leaving((), "a", below, "A", "a@example.org"))
    assert (below / "a/diary.txt").read_text(encoding="utf-8") == FAMILY
    assert sorted(one.name for one in below.iterdir()) == ["a", "taken"]


def test_a_title_keeps_its_brackets_and_a_message_its_lines(place: Place) -> None:
    """`git am` takes `[el]` away, unless it is told not to. A line at which a message could end for
    it begins with a space, so nothing is lost for those either who only type `git am`."""
    message = "[el] Ένα\n\nπριν\n-- >8 --\nμετά"
    place.repo.commit({"docs/a.md": "x\n"}, message)
    folder = place.bench.folder / "a"
    code, told = asked(place, "--to", str(folder))
    assert code == 0, told
    into = place.bench.folder / "somebody"
    place.public.git.ask("clone", "-q", "--no-hardlinks", str(place.public.root), str(into))
    subprocess.run(
        ["/bin/bash", "-c", "\n".join(["set -e", *told["commands"]])],
        cwd=into, check=True, capture_output=True,
        env={**os.environ, "GIT_COMMITTER_NAME": "x", "GIT_COMMITTER_EMAIL": "x@example.org"},
    )  # fmt: skip
    assert Repo(into).git.line("log", "-1", "--format=%B") == message.replace("-- >8", " -- >8")


def test_a_name_in_a_message_is_found_at_its_commit(place: Place) -> None:
    """Nobody has the patch then, so its number alone helps nobody."""
    place.repo.commit({"docs/a.md": "x\n"}, "Αθώο")
    commit = place.repo.commit({"docs/b.md": "x\n"}, f"Και αυτό\n\nΤο ζήτησε ο {FAMILY}.")
    code, told = asked(place, "--to", str(place.bench.folder / "a"))
    [one] = told["more"]["found"]
    assert (code, one["fits"]) == (1, f"commits/{commit[:10]}")
    assert one["kind"] == f"in the message of the commit {commit[:10]}: your full name"
    # What the program shows for the own list fits.
    text = f'[[allow]]\nrule = "owner-data"\npath = "{one["fits"]}"\nreason = "they asked for it"\n'
    listed = place.home / "config/private-words.toml"
    listed.write_text(f"version = 1\n{text}", encoding="utf-8")
    code, told = asked(place, "--to", str(place.bench.folder / "a"))
    assert (code, told["allowed"][0]["allowed"]) == (0, "they asked for it"), told


@pytest.mark.parametrize(
    ("language", "nobody", "unreadable"),
    [
        ("el_GR.UTF-8", "δεν τα βρίσκει κανένα πρόγραμμα", "Ό,τι δεν διαβάζεται"),
        ("en_US.UTF-8", "No program finds these", "What cannot be read"),
    ],
)
def test_the_person_reads_what_no_program_finds(
    place: Place, language: str, nobody: str, unreadable: str
) -> None:
    """Before the commands, because with them it leaves."""
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    send = ("overlay", "export", "--all", *SIGN)
    code, said = typed(place.bench, *send, "--to", "a", language=language)
    assert code == 0, said
    before = said.split("git switch --create")[0]
    assert nobody in before and "ROT13" in before
    place.repo.commit({"docs/c.7z": b"7z\xbc\xaf\x27\x1c" + bytes(range(40))}, "Δύο")
    code, said = typed(place.bench, *send, "--to", "b", language=language)
    assert (code, unreadable in said) == (1, True), said
