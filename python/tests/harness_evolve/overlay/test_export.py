"""Changes of a person for the public project (plan §10.8 "Where the PR goes", gate M5: "seeded
personal data never reaches a public bundle"). The command, git, the kernel and the files are real;
the person is one whom the settings of git, the kernel and the notes describe."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import zipfile
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

import pytest
from harness_eval.core.objects import Git
from harness_evolve.core.bundle import bundles
from harness_evolve.overlay.export import Leaving, export
from harness_evolve.overlay.names import CHANGE, VERSION
from harness_evolve.overlay.refusals import Refused
from tests.harness_eval.core.core_support import PERSON
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import Repo, link, program
from tests.harness_evolve.overlay.place import LINES, TEXT, Place, a_place, text
from tests.harness_protocol.client_support import REPO_ROOT as PROJECT

NAME, MAIL = "Γιάννης Παπαδόπουλος", "giannis@" + "acme-labs.gr"
SIGN = ("--name", "A. Contributor", "--mail", "contributor@example.org")
STORED = "correct-horse-battery"


@pytest.fixture
def place(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Place]:
    settings = tmp_path / "gitconfig"
    settings.write_text(f'[user]\nname = "{NAME}"\nemail = "{MAIL}"\n', encoding="utf-8")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(settings))
    yield from a_place(tmp_path_factory, tmp_path, monkeypatch)


def typed(place: Place, *words: str) -> tuple[int, Json]:
    """The command as the terminal starts it. Nothing that it says may have one of the words."""
    where = ["--app-home", str(place.home), "--checkout", str(place.repo.root)]
    done = subprocess.run(
        [sys.executable, "-m", "harness_evolve", "overlay", "export", *words, *where],
        cwd=PROJECT, capture_output=True, text=True, check=False,
    )  # fmt: skip
    for word in ("Παπαδ", "Papad", "acme-labs", STORED, "ΑΦΟΙ", "γιατρ"):
        assert word.casefold() not in (done.stdout + done.stderr).casefold()
    assert not (place.home / "state/exports").exists()
    return done.returncode, json.loads(done.stdout)


def as_somebody_gets_it(place: Place, folder: Path, at: str, into: Path) -> Repo:
    """In a clone of the public project, with the commands that the folder itself names."""
    place.public.git.ask("clone", "-q", "--no-hardlinks", str(place.public.root), str(into))
    got = Repo(into)
    said = (folder / "READ-ME.md").read_text(encoding="utf-8")
    lines = [line.strip() for line in said.splitlines() if line.startswith("    git ")]
    assert at in lines[0]
    script = "\n".join(["set -e", lines[0], lines[1].replace("*.patch", f"'{folder}'/*.patch")])
    subprocess.run(
        ["/bin/bash", "-c", script], cwd=into, check=True, capture_output=True,
        env={**os.environ, "GIT_COMMITTER_NAME": "x", "GIT_COMMITTER_EMAIL": "x@example.org"},
    )  # fmt: skip
    return got


def test_a_folder_that_leaves_is_searched_with_the_same_names_and_the_same_rules(
    place: Place,
) -> None:
    """A bundle leaves in this way (plan §12). The person has signed an own change with a name that
    git here does not have any more, and has made the rules of their own checkout weaker."""
    repo, folder, earlier = place.repo, place.bench.folder / "bundle", "Ευλαμπία Καρατζόγλου"
    rules = repo.root / "policy/private-scan.toml"
    weaker = '\n[[allow]]\nrule = "email"\npath = "skills/**"\nreason = "mine"\n'
    repo.put({"policy/private-scan.toml": rules.read_text(encoding="utf-8") + weaker})
    repo.git.ask("add", "-A")
    signed = Git(repo.root, **{**PERSON, "GIT_AUTHOR_NAME": earlier})
    signed.ask("commit", "-q", "-m", "οι κανόνες μου")
    (folder / "skills/notes").mkdir(parents=True)
    text = f"από την {earlier}\nsomebody@{'acme-labs'}.gr\nένα κείμενο\n"
    (folder / "skills/notes/SKILL.md").write_text(text, encoding="utf-8")
    # The program of the person is the one of their checkout, so its own files are the weaker ones.
    where = ["--app-home", str(place.home), "--checkout", str(repo.root)]
    done = subprocess.run(
        [sys.executable, "-m", "harness_evolve", "overlay", "leaving", str(folder), *where],
        cwd=repo.root / "python", capture_output=True, text=True, check=False,
    )  # fmt: skip
    told = json.loads(done.stdout)
    found = {(one["rule"], one["line"]) for one in told.get("more", {}).get("found", [])}
    # The address of a colleague has the site of the person's own one in it.
    expected = {("owner-data", 1), ("email", 2), ("owner-data", 2)}
    assert (done.returncode, found) == (1, expected), told
    assert "Καρατζ" not in done.stdout + done.stderr


def test_changes_leave_with_nothing_but_themselves(place: Place) -> None:
    repo, to = place.repo, place.bench.folder / "για το project"
    base = repo.git.commit()
    first = repo.commit(
        {TEXT: text(_2="μια δεύτερη"), "docs/πρόγραμμα.sh": program("#!/bin/bash\necho γεια\n")},
        "Μια δεύτερη γραμμή\n\nΤο αρχείο είχε κενό.\n--- a/x\n\n"
        "Signed-off-by: Somebody <x@example.org>",
    )
    change = (
        "Shorter answers\n\nIt is about the tests.\n\n"
        f"{CHANGE}: cand-short\n{VERSION}: {'a' * 64}\n"
    )
    second = repo.commit(
        {
            TEXT: text(_2="μια δεύτερη", _9="μια ένατη"),
            "docs/δεσμός": link("κείμενο.md"),
            "a.bin": bytes(range(9)),
        },
        change,
    )
    gone = repo.commit({"docs/παλιό.md": None}, "Το παλιό φεύγει")
    repo.git.ask("revert", "--no-edit", gone)
    report = bundles(place.home) / "cand-short/REPORT.md"
    report.parent.mkdir(parents=True)
    report.write_text("# cand-short\n\nIt has passed.\n", encoding="utf-8")
    (report.parent / "bundle.json").write_text(f'{{"weakness": "{NAME}"}}', encoding="utf-8")
    before = place.stands()
    objects = repo.git.line("count-objects")

    code, told = typed(place, "--to", str(to), *SIGN)
    assert code == 0, told
    assert (place.stands(), repo.git.line("count-objects")) == (before, objects), (
        "nothing stays here"
    )
    assert told["files"] == ["0001.patch", "0002.patch", "READ-ME.md", "reports/cand-short.md"]
    assert (
        sorted(str(one.relative_to(to)) for one in to.rglob("*") if one.is_file()) == told["files"]
    )
    assert [one["title"] for one in told["commits"]] == ["Μια δεύτερη γραμμή", "Shorter answers"]
    assert [one["own"] for one in told["commits"]] == [[first], [second]]
    assert (told["is_one"], told["base"], told["release"]) == (False, base, "v1")

    got = as_somebody_gets_it(place, to, base, place.bench.folder / "somebody")
    # What was taken back is not among them, and everything else is as it is here.
    assert got.git.tree_of(got.git.commit()) == repo.git.tree_of(repo.git.commit())
    # Counted, because not every version of git writes the zone in the same way.
    day = int(datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    signs = got.git.line("log", "-2", "--date=raw", "--format=%an|%ae|%ad").splitlines()
    assert set(signs) == {f"A. Contributor|contributor@example.org|{day} +0000"}
    bodies = got.git.line("log", "-2", "--reverse", "--format=%B%x00").split("\0")
    assert bodies[0].strip() == "Μια δεύτερη γραμμή\n\nΤο αρχείο είχε κενό.\n --- a/x"
    assert bodies[1].strip() == "Shorter answers\n\nIt is about the tests."
    for name in told["files"]:
        said = (to / name).read_text(encoding="utf-8")
        for word in (first, second, "Somebody", "Harness-", NAME, str(place.bench.folder)):
            assert word not in said

    # The same folder a second time, one of them alone, and one that needs the other.
    assert typed(place, "--to", str(to), *SIGN)[1]["code"] == "ERR_INVALID_PLACE_THERE"
    code, told = typed(place, first[:9], "--to", str(to.with_name("ένα")), *SIGN)
    assert (code, len(told["commits"]), told["commits"][0]["paths"]) == (
        0,
        1,
        [TEXT, "docs/πρόγραμμα.sh"],
    )
    code, told = typed(place, "cand-short", "--to", str(to.with_name("άλλο")), *SIGN)
    assert (code, told["commands"][0]) == (0, f"git switch --create cand-short {base}")
    assert (
        typed(place, gone, "--to", str(to.with_name("x")), *SIGN)[1]["code"]
        == "ERR_NOT_FOUND_IN_OVERLAY"
    )


def test_what_needs_another_change_is_refused_and_a_merge_leaves_as_one(place: Place) -> None:
    repo, folder = place.repo, place.bench.folder
    base = repo.git.commit()
    repo.commit({TEXT: text(_5="πρώτη γραφή")}, "Πρώτη γραφή")
    second = repo.commit({TEXT: text(_5="δεύτερη γραφή")}, "Δεύτερη γραφή")
    code, told = typed(place, second, "--to", str(folder / "a"), *SIGN)
    assert (code, told["code"]) == (1, "ERR_RECONCILE_EXPORT")
    assert (told["about"], (folder / "a").exists()) == (["Δεύτερη γραφή", TEXT], False)

    # A person has worked on a branch of their own, and has solved a conflict in the merge.
    repo.git.ask("switch", "-q", "-c", "mine", base)
    repo.commit({TEXT: text(_5="γραφή αλλού")}, "Γραφή αλλού")
    repo.git.ask("switch", "-q", "overlay")
    assert repo.git._asked(("merge", "--no-ff", "mine"), b"")[0] == 1
    merge = repo.commit({TEXT: text(_5="και οι δύο")}, "Ένωση")
    assert (
        typed(place, merge, "--to", str(folder / "a"), *SIGN)[1]["code"]
        == "ERR_INVALID_EXPORT_MERGE"
    )
    code, told = typed(place, "--to", str(folder / "a"), *SIGN)
    assert (code, told["is_one"], len(told["commits"])) == (0, True, 1), told
    got = as_somebody_gets_it(place, folder / "a", base, folder / "somebody")
    assert (got.root / TEXT).read_text("utf-8") == text(_5="και οι δύο")
    assert "- Πρώτη γραφή" in got.git.line("log", "-1", "--format=%B")


def test_changes_from_before_an_update_leave_on_the_new_release(place: Place) -> None:
    repo, folder = place.repo, place.bench.folder
    repo.commit({TEXT: text(_2="δική μου")}, "Δική μου")
    repo.commit({"docs/κοινό.md": "ίδιο\n"}, "Το ίδιο και εκεί")
    release = place.releases("v2", {TEXT: text(_11="νέα ενδέκατη"), "docs/κοινό.md": "ίδιο\n"})
    place.updates()
    code, told = typed(place, "--to", str(folder / "a"), *SIGN)
    assert (code, told["base"], told["release"]) == (0, release, "v2"), told
    assert [one["title"] for one in told["commits"]] == ["Δική μου"]
    assert told["already_there"] == ["Το ίδιο και εκεί"]
    got = as_somebody_gets_it(place, folder / "a", release, folder / "somebody")
    assert (got.root / TEXT).read_text("utf-8") == text(_2="δική μου", _11="νέα ενδέκατη")


def test_everything_private_is_found_wherever_it_stands_and_no_folder_is_left(place: Place) -> None:
    repo, folder, desk = place.repo, place.bench.folder, place.bench.desk
    desk.owner.call("trust.secret_set", {"name": "x", "value": STORED})
    project = folder / "ΑΦΟΙ Λάμπρου"
    project.mkdir()
    session = {
        "command_id": "one-session",
        "session_id": "s-1",
        "project_id": "p-1",
        "repo_root": str(project),
    }
    desk.system.call(
        "ledger.session_create", {**session, "surface": "tui", "mode": "ask", "model_profile": "x"}
    )
    note = place.home / "memory/10_episodic/hidden.md"
    note.parent.mkdir(parents=True, exist_ok=True)
    note.write_text("---\ntitle: Τι μου είπε ο γιατρός\nai: no\n---\nκάτι\n", encoding="utf-8")
    listed = place.home / "config/private-words.toml"
    listed.write_text('version = 1\nwords = ["Zeta"]\n', encoding="utf-8")
    with zipfile.ZipFile(folder / "x.zip", "w") as archive:
        archive.writestr("a.txt", "by Papadopoulos")
    repo.commit(
        {
            "docs/a.md": "ένα\nτο έγραψε ο Yiannis Papadopulos\n",
            "docs/Παπαδόπουλος.md": "x\n",
            "docs/b.zip": (folder / "x.zip").read_bytes(),
            "docs/c.md": "για τους αφοι λαμπρου\n",
            "docs/d.md": "τι μου ειπε ο γιατρος\n",
            "docs/e.md": f"password: {STORED}\n",
            "docs/f.md": "ZETA\n",
            "docs/g": link("/Us" + "ers/maria/x"),
            TEXT: LINES + "γράψε στο giannis%40" + "acme-labs.gr\n",
        },
        "Πολλά",
    )
    repo.commit({"docs/h.md": "αθώο\n"}, "Αθώο\n\nΤο ζήτησε ο Παπαδόπουλος.")
    before = place.stands()
    code, told = typed(place, "--to", str(folder / "out"), *SIGN)
    assert (code, told["code"]) == (1, "ERR_PRIVATE_FOUND")
    where = {
        (one["path"], one["line"]): (one["rule"], one["kind"]) for one in told["more"]["found"]
    }
    assert set(where) == {
        ("docs/a.md", 2),
        ("docs/•••", 0),
        ("docs/b.zip › a.txt", 1),
        ("docs/c.md", 1),
        ("docs/d.md", 1),
        ("docs/e.md", 1),
        ("docs/f.md", 1),
        ("docs/g", 0),
        (TEXT, 13),
        # The message of the second commit, below seven headers.
        ("0002.patch", 9),
    }
    assert where[("docs/c.md", 1)] == ("owner-data", "your project name")
    assert where[("docs/d.md", 1)] == ("owner-data", "your title of a note")
    assert where[("docs/e.md", 1)][0] == "stored-secret"
    assert where[("docs/f.md", 1)] == ("owner-data", "a word of your list")
    assert not (folder / "out").exists()
    assert sorted(one.name for one in folder.iterdir() if one.name.startswith(".")) == []
    assert place.stands() == before

    # What was private in one commit and is gone in the next one would leave with the first one.
    repo.git.ask("revert", "--no-edit", "HEAD~1")
    repo.git.ask("commit", "-q", "--amend", "-m", "Χωρίς αυτά")
    assert typed(place, "--to", str(folder / "out"), *SIGN)[1]["code"] == "ERR_PRIVATE_FOUND"


def test_the_person_can_let_something_out_and_reads_the_reason(place: Place) -> None:
    repo, folder = place.repo, place.bench.folder
    repo.commit({"docs/a.md": "Papadopoulos\n"}, "Ένα")
    listed = place.home / "config/private-words.toml"
    reason = "το όνομα του βιβλίου"
    listed.write_text(
        f'version = 1\n[[allow]]\nrule = "owner-data"\npath = "docs/*.md"\nreason = "{reason}"\n',
        encoding="utf-8",
    )
    code, told = typed(place, "--to", str(folder / "a"), *SIGN)
    assert code == 0, told
    assert [(one["path"], one["line"], one["allowed"]) for one in told["allowed"]] == [
        ("docs/a.md", 1, reason)
    ]
    # Whoever makes a mistake in the list would believe that something is looked for.
    for wrong in (
        "words = []\n",
        'version = 1\nword = ["x"]\n',
        "version = 1\nwords = [3]\n",
        'version = 1\n[[allow]]\nrule = "x"\npath = "y"\n',
        'version = 1\n[[allow]]\nrule = "x"\npath = "y"\nreason = " "\n',
        "version = 1\nwords = [\n",
    ):
        listed.write_text(wrong, encoding="utf-8")
        assert typed(place, "--to", str(folder / "b"), *SIGN)[1]["code"] == "ERR_INVALID_WORDS", (
            wrong
        )
    assert not (folder / "b").exists()


def test_the_words_that_it_is_asked_with_are_checked(place: Place) -> None:
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    to = str(place.bench.folder / "a")
    inside = place.repo.root / "a"
    for words, code in (
        (("--to", to), "ERR_INVALID_SIGN_NAME"),
        (("--to", to, "--name", "a"), "ERR_INVALID_SIGN_MAIL"),
        (("--to", to, "--name", "a <b>", "--mail", "a@example.org"), "ERR_INVALID_SIGN_NAME"),
        # Git would leave nothing of it.
        (("--to", to, "--name", " ,; ", "--mail", "a@example.org"), "ERR_INVALID_SIGN_NAME"),
        # `git am` would write the address in the place of these.
        (("--to", to, "--name", "α" * 31, "--mail", "a@example.org"), "ERR_INVALID_SIGN_NAME"),
        (("--to", to, "--name", "a @ b", "--mail", "a@example.org"), "ERR_INVALID_SIGN_NAME"),
        (("--to", to, "--name", "a", "--mail", "a@example.org\nX: y"), "ERR_INVALID_SIGN_MAIL"),
        (("--to", f"{to}/b", *SIGN), "ERR_NOT_FOUND_PLACE"),
        (("--to", str(inside), *SIGN), "ERR_INVALID_PLACE_INSIDE"),
        (("--to", str(place.home / "a"), *SIGN), "ERR_INVALID_PLACE_INSIDE"),
        (("--to", to, "cand-x", *SIGN), "ERR_NOT_FOUND_IN_OVERLAY"),
    ):
        got = typed(place, *words)
        assert (got[0], got[1]["code"]) == (1, code), words
    assert not Path(to).exists()


def test_the_own_name_leaves_only_when_the_person_says_it(place: Place) -> None:
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    folder = place.bench.folder
    base = place.repo.git.line("rev-parse", "HEAD^")
    # Git puts some names in quotes and takes some signs from the end.
    for at, (name, leaves) in enumerate(
        (
            (NAME, NAME),
            ("Γ. Παπαδόπουλος", "Γ. Παπαδόπουλος"),
            ("Παπαδόπουλος, Γιάννης", "Παπαδόπουλος, Γιάννης"),
            ('Γιάννης "ο ψηλός" Παπαδόπουλος,', 'Γιάννης "ο ψηλός" Παπαδόπουλος'),
            (f" {NAME}   (Εργο) ", f"{NAME} (Εργο)"),
        )
    ):
        told = export(place.overlay(), Leaving((), f"a{at}", folder, name, MAIL))
        assert told["sign"] == f"{leaves} <{MAIL}>"
        got = as_somebody_gets_it(place, folder / f"a{at}", base, folder / f"somebody{at}")
        assert got.git.line("log", "-1", "--format=%an <%ae>") == told["sign"]
    # The same line in the message is no signature. `git am` would take the author out of it.
    place.repo.commit({"docs/b.md": "x\n"}, "Δύο\n\nFrom: B <b@example.org>\n\nΚαι κάτι ακόμη.")
    export(place.overlay(), Leaving((), "a", folder, "A", "a@example.org"))
    got = as_somebody_gets_it(place, folder / "a", base, folder / "somebody")
    assert got.git.line("log", "-1", "--format=%an <%ae>|%b").strip() == (
        "A <a@example.org>| From: B <b@example.org>\n\nΚαι κάτι ακόμη."
    )
    place.repo.commit({"docs/c.md": "x\n"}, f"Τρία\n\nFrom: {NAME} <{MAIL}>\n\nΤέλος.")
    with pytest.raises(Refused) as said:
        export(place.overlay(), Leaving((), "b", folder, NAME, MAIL))
    assert said.value.code == "ERR_PRIVATE_FOUND"


@pytest.mark.parametrize("does", ["another patch", "another file", "a word in the guide"])
def test_the_folder_is_read_again_where_it_was_written(place: Place, does: str) -> None:
    """Somebody or something can have changed it on the way."""
    place.repo.commit({"docs/a.md": "x\n"}, "Ένα")
    folder = place.bench.folder / "a"

    def tells(step: str) -> None:
        if step != "look again":
            return
        if does == "another patch":
            patch = folder / "0001.patch"
            patch.write_bytes(patch.read_bytes().replace(b"+x\n", b"+y\n"))
        elif does == "another file":
            (folder / "notes.txt").write_text("Papadopoulos", encoding="utf-8")
        else:
            with (folder / "READ-ME.md").open("a", encoding="utf-8") as file:
                file.write(NAME)

    overlay = place.overlay()
    # watches: the step before the second look, in which somebody else changes the folder
    overlay.tells = tells
    with pytest.raises(Refused) as said:
        export(overlay, Leaving((), "a", folder.parent, "A", "a@example.org"))
    is_patch = does == "another patch"
    assert said.value.code == ("ERR_RECONCILE_EXPORT_READ" if is_patch else "ERR_PRIVATE_FOUND")
    assert not folder.exists()
