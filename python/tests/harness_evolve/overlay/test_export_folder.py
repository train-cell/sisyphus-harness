"""A folder of a person that is about to leave this computer (plan §12 "Bundles", §16.5): the scan
of `overlay export` for any folder. The command, git, the kernel, the notes and the files are real;
the person is one whom the settings of git, the kernel and the notes describe."""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from harness_evolve.observe.record import Json
from tests.harness_memory.memory_support import Lab, a_lab
from tests.harness_protocol.client_support import REPO_ROOT

NAME, MAIL = "Γιάννης Παπαδόπουλος", "giannis@" + "acme-labs.gr"
STORED = "correct-horse-battery"
# In pieces: what stands as a whole in the release, and so in this file, is public.
PROJECT = " ".join(["ΑΦΟΙ", "Μελισσουργού"])
NOTE = " ".join(["Τι μου είπε", "ο δικηγόρος"])
CLEAN = {
    "hub.json": b"{}\n",
    "skills/notes/SKILL.md": "Γράφε σύντομα.\n".encode(),
}


@dataclass
class Desk:
    lab: Lab
    folder: Path

    def looks(self, files: dict[str, bytes], name: str = "out") -> tuple[int, Json]:
        """Nothing that the command says may have one of the words of the person."""
        folder = self.folder / name
        for path, data in files.items():
            (folder / path).parent.mkdir(parents=True, exist_ok=True)
            (folder / path).write_bytes(data)
        done = subprocess.run(
            [sys.executable, "-m", "harness_evolve", "overlay", "leaving", str(folder),
             "--app-home", str(self.lab.home), "--checkout", str(REPO_ROOT)],
            cwd=REPO_ROOT, capture_output=True, text=True, check=False,
        )  # fmt: skip
        for word in ("Παπαδ", "Papad", "acme-labs", STORED, "μελισσουργ", "δικηγ"):
            assert word.casefold() not in (done.stdout + done.stderr).casefold()
        assert {path: (folder / path).read_bytes() for path in files} == files
        assert done.stdout, done.stderr
        return done.returncode, json.loads(done.stdout)


@pytest.fixture(scope="module")
def desk(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Desk]:
    folder = tmp_path_factory.mktemp("person")
    settings = folder / "gitconfig"
    settings.write_text(f'[user]\nname = "{NAME}"\nemail = "{MAIL}"\n', encoding="utf-8")
    with pytest.MonkeyPatch.context() as monkeypatch:
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(settings))
        for lab in a_lab():
            lab.owner.call("trust.secret_set", {"name": "x", "value": STORED})
            project = folder / PROJECT
            project.mkdir()
            session = {"session_id": "s-1", "project_id": "p-1", "repo_root": str(project)}
            session |= {"surface": "tui", "mode": "ask", "model_profile": "x"}
            lab.system.call("ledger.session_create", {"command_id": "one-session", **session})
            note = lab.home / "memory/10_episodic/hidden.md"
            note.parent.mkdir(parents=True, exist_ok=True)
            text = f"---\ntitle: {NOTE}\nai: no\n---\nκάτι\n"
            note.write_text(text, encoding="utf-8")
            yield Desk(lab, folder)


def own_list(desk: Desk, text: str) -> None:
    place = desk.lab.home / "config/private-words.toml"
    place.parent.mkdir(exist_ok=True)
    place.write_text(text, encoding="utf-8")


def test_a_folder_without_anything_private_passes(desk: Desk) -> None:
    code, told = desk.looks(CLEAN, "clean")
    assert (code, told["allowed"], told["pictures"]) == (0, [], []), told


def test_everything_private_is_found_in_the_files_and_in_their_names(desk: Desk) -> None:
    own_list(desk, 'version = 1\nwords = ["Zeta"]\n')
    code, told = desk.looks(
        {
            **CLEAN,
            "plugins/a/organ.json": b'{"owner": "Yiannis Papadopulos"}\n',
            "plugins/a/b.md": "ένα\nγια τους αφοι μελισσουργου\n".encode(),
            "plugins/a/c.md": "τι μου ειπε ο δικηγορος\n".encode(),
            "plugins/a/d.md": f"password: {STORED}\n".encode(),
            "plugins/a/e.md": ("/Us" + "ers/maria/x\n").encode(),
            "profiles/zeta.json": b"{}\n",
            "skills/notes/f.md": b"see .env\n",
            "skills/notes/.env": b"A=1\n",
        }
    )
    assert (code, told["code"]) == (1, "ERR_PRIVATE_FOUND"), told
    where = {(one["path"], one["line"]): one["rule"] for one in told["more"]["found"]}
    assert where == {
        ("plugins/a/organ.json", 1): "owner-data",
        ("plugins/a/b.md", 2): "owner-data",
        ("plugins/a/c.md", 1): "owner-data",
        ("plugins/a/d.md", 1): "stored-secret",
        ("plugins/a/e.md", 1): "home-path",
        ("profiles/•••", 0): "owner-data",
        ("skills/notes/.env", 0): "private-file",
    }


def test_the_person_lets_something_out_with_a_reason(desk: Desk) -> None:
    allow = '[[allow]]\nrule = "owner-data"\npath = "plugins/b/*"\nreason = "το βιβλίο μου"\n'
    own_list(desk, f"version = 1\n{allow}")
    code, told = desk.looks({"plugins/b/a.md": "Παπαδόπουλος Γιάννης\n".encode()}, "book")
    assert code == 0, told
    # One line can be found as two kinds, such as the name and the beginning of an address.
    assert {(one["path"], one["allowed"]) for one in told["allowed"]} == {
        ("plugins/b/a.md", "το βιβλίο μου")
    }
    own_list(desk, 'version = 1\nword = ["x"]\n')
    assert desk.looks(CLEAN, "typo")[1]["code"] == "ERR_INVALID_WORDS"
    own_list(desk, "version = 1\n")


def test_a_link_and_a_folder_that_is_not_there_are_refused(desk: Desk) -> None:
    folder = desk.folder / "linked"
    folder.mkdir()
    (folder / "hosts").symlink_to("/etc/hosts")
    code, told = desk.looks({}, "linked")
    assert (code, [one["rule"] for one in told["more"]["found"]]) == (1, ["outside-link"])
    code, told = desk.looks({}, "none")
    assert (code, told["code"]) == (1, "ERR_NOT_FOUND_PLACE")


def test_the_name_of_an_empty_folder_is_read(desk: Desk) -> None:
    (desk.folder / "empty/notes/giannis-papadopoulos").mkdir(parents=True)
    code, told = desk.looks(CLEAN, "empty")
    kinds = {one["kind"] for one in told["more"]["found"]}
    assert (code, "in the name of the file: your full name" in kinds) == (1, True)


def test_the_site_behind_the_own_address_is_found(
    desk: Desk, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The address was found, and the server of the company below the same name was not."""
    settings, site = tmp_path / "gitconfig", "karatz" + "-foods.gr"
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(settings))
    files = {**CLEAN, "a.toml": f'url = "https://git.{site}/x"\n'.encode()}
    settings.write_text(f'[user]\nemail = "eleni@{site}"\n', encoding="utf-8")
    code, told = desk.looks(files, "with a site")
    [hit] = told["more"]["found"]
    assert (code, hit["path"], hit["kind"]) == (1, "a.toml", "your mail domain")
    # Millions have an address there, and it is in many a text.
    settings.write_text('[user]\nemail = "eleni@g' + 'mail.com"\n', encoding="utf-8")
    assert desk.looks({**files, "b.md": b"see g" + b"mail.com\n"}, "of everybody")[0] == 0
