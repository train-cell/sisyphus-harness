"""How the checkout of a person is looked at: with none of the programs that their settings name,
and with what their own git leaves out (plan §16.2)."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_evolve.overlay.standing import look
from tests.harness_evolve.overlay.overlay_support import Repo


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The home of a person, whose git has settings for every repository."""
    made = tmp_path / "home"
    (made / ".config/git").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(made))
    for name in ("XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL"):
        monkeypatch.delenv(name, raising=False)
    return made


def test_what_the_git_of_the_person_leaves_out_everywhere_is_left_out(
    tmp_path: Path, home: Path
) -> None:
    """`overlay begin --with-edits` puts every file that git does not know into a commit. A file
    with keys that the person's git has never shown would come with them."""
    repo = Repo.made(tmp_path / "own", {"a.txt": "άλφα\n", ".gitignore": "*.log\n"})
    repo.put({"κλειδιά.env": "TOKEN=1\n", ".DS_Store": b"\0", "νέο.txt": "νέο\n", "x.log": "x\n"})
    # Where git looks when no setting names a file.
    (home / ".config/git/ignore").write_text(".DS_Store\n*.env\n", encoding="utf-8")
    assert look(repo.root).beside == ("νέο.txt",)
    # The setting has the last word, and `~` in it is the home.
    settings = home / ".gitconfig"
    settings.write_text("[core]\n\texcludesFile = ~/mine\n", encoding="utf-8")
    (home / "mine").write_text("νέο.txt\n", encoding="utf-8")
    assert look(repo.root).beside == (".DS_Store", "κλειδιά.env")
    # One that is not there leaves nothing out, and a repository can have its own.
    (home / "mine").unlink()
    assert look(repo.root).beside == (".DS_Store", "κλειδιά.env", "νέο.txt")
    (tmp_path / "own-list").write_text("*.env\n", encoding="utf-8")
    repo.git.ask("config", "core.excludesFile", str(tmp_path / "own-list"))
    assert look(repo.root).beside == (".DS_Store", "νέο.txt")


def test_the_settings_of_the_person_start_no_program(tmp_path: Path, home: Path) -> None:
    ran = tmp_path / "ran"
    (home / ".gitconfig").write_text(
        f'[core]\n\tfsmonitor = touch "{ran}"\n\tpager = touch "{ran}"\n'
        f'\tsshCommand = touch "{ran}"\n[alias]\n\tconfig = !touch "{ran}"\n',
        encoding="utf-8",
    )
    repo = Repo.made(tmp_path / "own", {"a.txt": "άλφα\n"})
    repo.put({"νέο.txt": "νέο\n"})
    assert look(repo.root).beside == ("νέο.txt",)
    assert not ran.exists()
