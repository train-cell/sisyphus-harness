"""An overlay that begins on a commit of the person (plan §16.2, gate M5: "seeded personal data
never reaches a public bundle"). Nobody else has that commit, so nothing in it is public, and the
person hears it. Nobody here is a real person."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.overlay import Overlay
from harness_evolve.overlay.names import BASE, BRANCH
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import What
from tests.harness_evolve.overlay.place import TEXT, Place, a_place, text
from tests.harness_protocol.client_support import REPO_ROOT as PROJECT

SIGN = ("--name", "A. Contributor", "--mail", "contributor@example.org")
MINE, KIND = "karatzdev", "your mail address"
TITLE = "Τι μου είπε ο γείτονας χθες"


@pytest.fixture
def place(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Place]:
    settings = tmp_path / "gitconfig"
    mail = f"{MINE}@" + "mail.example.net"
    settings.write_text(f'[user]\nname = "Τ. Κ."\nemail = "{mail}"\n', encoding="utf-8")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(settings))
    yield from a_place(tmp_path_factory, tmp_path, monkeypatch)


def asked(place: Place, to: str, *names: str) -> tuple[int, Json]:
    where = ["--app-home", str(place.home), "--checkout", str(place.repo.root)]
    more = ["--to", str(place.bench.folder / to), *names, *SIGN, *where]
    done = subprocess.run(
        [sys.executable, "-m", "harness_evolve", "overlay", "export", *more],
        cwd=PROJECT, capture_output=True, text=True, check=False,
    )  # fmt: skip
    print(done.stdout, done.stderr)
    return done.returncode, json.loads(done.stdout)


def begins_on(place: Place, files: dict[str, What]) -> str:
    """As after `overlay begin` on a commit of the person, which no tag and no other branch has."""
    git = place.repo.git
    git.ask("switch", "-q", "--detach")
    base = place.repo.commit(files, "Δικό μου")
    git.ask("update-ref", f"refs/heads/{BRANCH}", base)
    git.ask("symbolic-ref", "HEAD", f"refs/heads/{BRANCH}")
    git.ask("update-ref", BASE, base)
    return base


def kinds(told: Json) -> set[tuple[str, int, str]]:
    return {(one["path"], one["line"], one["kind"]) for one in told["more"]["found"]}


def test_what_stands_in_the_own_base_is_no_public_word(place: Place) -> None:
    """The title of a note is not looked for when the release has it already. It was not looked for
    either when only the person had that "release"."""
    note = place.home / "memory/notes/a.md"
    note.parent.mkdir(parents=True, exist_ok=True)
    note.write_text(f"---\ntitle: {TITLE}\n---\nx\n", encoding="utf-8")
    base = begins_on(place, {"docs/mine.md": f"{TITLE}\n"})
    place.repo.commit({"docs/new.md": f"{TITLE}\n"}, "Ένα")
    code, told = asked(place, "a")
    assert (code, kinds(told)) == (1, {("docs/new.md", 1, "your title of a note")})
    place.repo.git.ask("update-ref", "refs/remotes/origin/main", base)
    code, told = asked(place, "b")
    assert (code, told["known"]) == (0, 1)


def test_the_line_that_git_writes_beside_a_place_is_read(place: Place) -> None:
    """`@@ -20,7 +20,7 @@ def mine():` is a line from far above the change."""
    lines = [f"def {MINE}():", *(f"    x = {number}" for number in range(20))]
    begins_on(place, {"tools/x.py": "\n".join(lines) + "\n"})
    lines[18] = "    x = 'νέο'"
    place.repo.commit({"tools/x.py": "\n".join(lines) + "\n"}, "Ένα")
    code, told = asked(place, "a")
    assert (code, kinds(told)) == (1, {("tools/x.py", 1, f"from before your changes: {KIND}")})


def test_an_own_line_is_not_called_older_than_the_changes(place: Place) -> None:
    """The second patch takes away what the first has brought, and the person has to go to the
    first one."""
    begins_on(place, {"docs/a.md": "ένα\nδύο\n", "docs/old.md": f"{MINE}\n"})
    place.repo.commit({"docs/a.md": f"ένα\n{MINE}\nδύο\n", "docs/b.md": f"{MINE}\n"}, "Ένα")
    place.repo.commit({"docs/a.md": "ένα\nδύο\n", "docs/b.md": None, "docs/old.md": None}, "Δύο")
    code, told = asked(place, "a")
    old = ("docs/old.md", 1, f"from before your changes: {KIND}")
    assert (code, kinds(told)) == (1, {("docs/a.md", 2, KIND), ("docs/b.md", 1, KIND), old})


def test_an_attribute_of_the_checkout_hides_no_line(place: Place) -> None:
    """With `binary` in `.gitattributes` git would pack the old text into the patch."""
    before: dict[str, What] = {".gitattributes": "*.txt binary\n", "a.txt": f"ένα\n{MINE}\nx\n"}
    begins_on(place, before)
    place.repo.commit({"a.txt": "ένα\n"}, "Ένα")
    code, told = asked(place, "a")
    assert (code, kinds(told)) == (1, {("a.txt", 2, f"from before your changes: {KIND}")})


def test_a_release_without_a_tag_that_an_update_has_brought_is_public(place: Place) -> None:
    """It comes from the project, and the person has said so."""
    release = place.public.commit({TEXT: text(_1="νέα πρώτη")}, "Χωρίς tag")
    place.updates()
    place.repo.commit({"docs/new.md": "νέο\n"}, "Ένα")
    code, told = asked(place, "a")
    assert (code, told["base"], told["notes"]) == (0, release, [])


def test_the_beginning_says_when_nobody_else_has_the_commit(place: Place) -> None:
    git, home = place.repo.git, place.home
    git.ask("switch", "-q", "main")
    git.ask("update-ref", "-d", f"refs/heads/{BRANCH}")
    git.ask("update-ref", "-d", BASE)
    (home / "state/overlay.json").unlink(missing_ok=True)

    def notes(release: str | None = None) -> list[str]:
        told = Overlay(place.repo.root, home, place.bench.desk.system).begin(release)
        return [one["code"] for one in told["notes"]]

    release = git.commit()
    git.ask("tag", "v0", release)
    assert notes() == []
    place.repo.commit({"docs/mine.md": f"{MINE}\n"}, "Δικό μου")
    assert notes() == ["own_release"]
    assert notes(release) == []


def test_a_finding_names_its_commit_and_the_commands_that_make_it_anew(place: Place) -> None:
    """A later commit has taken the line out, and an update came between. The commands are the ones
    that the person reads, run as they stand there."""
    repo, git = place.repo, place.repo.git
    first = repo.commit({"docs/a.md": f"ένα\n{MINE}\n"}, "Ένα")
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    place.updates()
    repo.commit({"docs/a.md": "ένα\n"}, "Χωρίς τη γραμμή")
    repo.commit({"docs/b.md": "δύο\n"}, "Δύο")
    code, told = asked(place, "a")
    more = told["more"]
    assert (code, [one["commit"] for one in more["found"]]) == (1, [first[:10]])
    assert more["anew"]["commits"] == [first[:10]]

    begin, *rest = more["anew"]["commands"]
    chooses = f"sed -i.bak 's/^pick {first[:7]}/edit {first[:7]}/'"
    env = {**os.environ, "GIT_SEQUENCE_EDITOR": chooses, "GIT_EDITOR": "true"}
    subprocess.run(["/bin/sh", "-c", begin], cwd=repo.root, env=env, check=True)
    assert MINE in (repo.root / "docs/a.md").read_text(encoding="utf-8")
    repo.put({"docs/a.md": "ένα\n"})
    for command in rest:
        subprocess.run(["/bin/sh", "-c", command], cwd=repo.root, env=env, check=True)
    assert git.line("status", "--porcelain") == ""
    code, told = asked(place, "b")
    assert (code, [one["title"] for one in told["commits"]]) == (0, ["Ένα", "Δύο"])
    assert MINE not in "".join(
        one.read_text(encoding="utf-8") for one in (place.bench.folder / "b").iterdir()
    )


def test_a_line_that_a_change_writes_a_second_time_is_read(place: Place) -> None:
    """It stands in the own base already, far from the change. So it was neither new nor beside
    something new, and it left."""
    # Git writes a line that begins with a letter behind `@@`, and that one is read anyway.
    mine = f"- {MINE}"
    lines = [mine, *(f"γραμμή {number}" for number in range(30))]
    begins_on(place, {"docs/a.md": "\n".join(lines) + "\n"})
    place.repo.commit({"docs/a.md": "\n".join([*lines, mine]) + "\n"}, "Ένα")
    code, told = asked(place, "a")
    assert (code, kinds(told)) == (1, {("docs/a.md", 1, f"from before your changes: {KIND}")})
