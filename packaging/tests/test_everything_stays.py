"""Everything of a person outlives an upgrade, the way back and an uninstall (plan section 18, gate
M8, section 16.6): the files of the home byte for byte with their rights and their times, their own
branch of the program, and every row of the ledger that a kernel of an earlier gate has written.

What the kernel itself writes when it opens an old ledger is in `test_older_ledgers.py`."""

from __future__ import annotations

import stat
import subprocess
from pathlib import Path

import pytest
from conftest_archive import build_archive
from contents import ROOT, program_schema
from copies import changes
from installed import Archive, Life, put_ledger
from test_older_ledgers import FACTS, ledger_of

NOW = program_schema(ROOT)
# Where the program keeps what belongs to its person, and one file that it does not know at all.
OF_THE_PERSON = {
    "memory/facts/σπίτι.md": "---\nid: one\n---\nΤο κλειδί είναι κάτω από τη γλάστρα.\n",
    "memory/journal/2026-12-01.md": "Σήμερα δούλεψε.\r\nNo newline at the end",
    "memory/index.sqlite": "\x00\x01 not a text\x00",
    "config/models.json": '{"providers": []}\n',
    "config/skills/γράμμα/SKILL.md": "---\nname: γράμμα\n---\nΓράψε σύντομα.\n",
    "config/skills/γράμμα/run.sh": "#!/bin/sh\necho γεια\n",
    "config/agents/critic.md": "---\nname: critic\n---\n",
    "config/private-words.toml": 'words = ["ένα"]\n',
    "store/artifacts/skill-one/live/SKILL.md": "learned\n",
    "cassettes/run-1.jsonl": "{}\n",
    "SOUL.md": "Μίλα μου στον ενικό.\n",
    "whatever I like.txt": "",
}


def is_program(name: str) -> bool:
    """What the commands themselves write: the ledger with its copies, and the lock of a kernel."""
    return name.startswith(("state/ledger", "run"))


def left(home: Path) -> dict[str, tuple[object, ...]]:
    """Each file and folder of the home with its kind, its rights, its time and its bytes."""
    found: dict[str, tuple[object, ...]] = {}
    for path in sorted(home.rglob("*")):
        name = str(path.relative_to(home))
        if is_program(name):
            continue
        seen = path.lstat()
        if path.is_symlink():
            found[name] = ("link", str(path.readlink()))
        elif path.is_dir():
            found[name] = ("folder", stat.S_IMODE(seen.st_mode))
        else:
            rights = stat.S_IMODE(seen.st_mode)
            found[name] = ("file", rights, seen.st_mtime_ns, path.read_bytes())
    return found


def git(folder: Path, *words: str) -> str:
    me = ("-c", "user.name=t", "-c", "user.email=t")
    done = subprocess.run(
        ["git", "-C", str(folder), *me, *words], capture_output=True, text=True, check=True
    )
    return done.stdout


def fills(home: Path) -> None:
    for name, text in OF_THE_PERSON.items():
        path = home / name
        # A folder of the home is closed to everybody else, as the program makes it.
        for folder in reversed(path.relative_to(home).parents[:-1]):
            (home / folder).mkdir(mode=0o700, exist_ok=True)
        path.write_bytes(text.encode())
        path.chmod(0o700 if name.endswith(".sh") else 0o600)
    (home / "config" / "skills" / "elsewhere").symlink_to(home / "memory")


def own_version(folder: Path) -> str:
    """The checkout of the person with a branch of theirs, as `overlay` makes it."""
    folder.mkdir()
    git(folder, "init", "--quiet", "-b", "main")
    (folder / "a.txt").write_text("of the release\n", encoding="utf-8")
    git(folder, "add", "."), git(folder, "commit", "--quiet", "-m", "release")
    git(folder, "switch", "--quiet", "-c", "overlay")
    (folder / "a.txt").write_text("δικό μου\n", encoding="utf-8")
    git(folder, "commit", "--quiet", "-am", "mine")
    (folder / "not committed.txt").write_text("yet\n", encoding="utf-8")
    return said_by_git(folder)


def said_by_git(folder: Path) -> str:
    return git(folder, "log", "--all", "--format=%H %s") + git(folder, "status", "--porcelain")


@pytest.fixture(scope="module")
def today(tmp_path_factory: pytest.TempPathFactory) -> Archive:
    return build_archive(tmp_path_factory.mktemp("today"), "0.2.0", small=True)


@pytest.mark.parametrize("tag", sorted(FACTS))
def test_every_file_and_every_row_outlives_the_upgrade_the_way_back_and_the_uninstall(
    tag: str, today: Archive, tmp_path: Path
) -> None:
    life = Life.begin(tmp_path)
    old = build_archive(tmp_path / "old", "0.1.0", small=True, schema=FACTS[tag]["schema"])
    assert life.install(old).code == 0
    put_ledger(life, ledger_of(tag))
    fills(life.app_home)
    checkout = life.person / "harness"
    mine = own_version(checkout)
    before = left(life.app_home)
    assert set(OF_THE_PERSON) < set(before)

    def is_whole() -> None:
        now = left(life.app_home)
        assert {name: now.get(name) for name in before} == before
        # What is new was made by the kernel when it opened the home: folders, locks, its own files.
        new = [name for name in set(now) - set(before) if now[name][0] != "folder"]
        ours = ("logs/", "secrets/", "state/", "store/store.lock", "store/artifacts/.locks/")
        assert [name for name in new if not name.startswith(ours)] == []
        assert said_by_git(checkout) == mine
        assert (checkout / "a.txt").read_text(encoding="utf-8") == "δικό μου\n"

    up = life.upgrade(today)
    assert up.code == 0, up.err
    is_whole()
    [backup] = life.copies("backup")
    back = life.rollback("--yes")
    assert back.code == 0, back.err
    is_whole()
    assert changes(backup, life.ledger) == []
    # Once more up, and then the program goes away. What it leaves is what the person had.
    assert life.upgrade(today).code == 0
    ledger = life.ledger.read_bytes()
    gone = life.uninstall()
    assert gone.code == 0, gone.err
    assert not life.place.exists() and str(life.app_home) in gone.out
    is_whole()
    assert life.ledger.read_bytes() == ledger
