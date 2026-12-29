"""Each command of the guide, asked of the installed program (plan section 16.6, card M8.1).

A file of a new part that is missing in the archive shows itself here: as a module that is not
found, a folder that is not there, or a step that only a checkout can take."""

from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from contents import command_name, manifest
from installed import Computer
from played import project

from conftest import ROOT, short_home

# What a program says that looks for something that is not in the archive.
BROKEN = re.compile(
    r"ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)|ENOENT|No such file|Traceback"
    r"|ModuleNotFoundError|ImportError|\n\s+at .*:\d+:\d+|ERR_INTERNAL|ERR_UNKNOWN"
    r"|setup\.sh|cargo build|pnpm install|is not there(?! yet| any more)"
)


def commands() -> list[str]:
    """The first words of each row of the table: small letters until the first other word."""
    guide = (ROOT / "docs" / "guides" / "CLI.md").read_text(encoding="utf-8")
    table = guide.partition("## Commands\n")[2].partition("\n## ")[0]
    rows = re.findall(r"^\| `([^`]+)` \|", table, flags=re.MULTILINE)
    found = []
    for row in rows:
        words = []
        for word in row.split():
            if not re.fullmatch(r"[a-z][a-z-]*", word):
                break
            words.append(word)
        found.append(" ".join(words))
    return list(dict.fromkeys(found))


def test_each_command_of_the_guide_explains_itself(computer: Computer) -> None:
    names = commands()
    assert len(names) > 90 and "run" in names and "places add" in names

    def ask(name: str) -> str | None:
        done = computer.run(*name.split(), "--help")
        is_right = done.returncode == 0 and f"{command_name()} {name}" in done.stdout
        return None if is_right and not BROKEN.search(done.stdout + done.stderr) else done.stderr

    with ThreadPoolExecutor(8) as pool:
        wrong = {
            name: said
            for name, said in zip(names, pool.map(ask, names), strict=True)
            if said is not None
        }
    assert wrong == {}, "\n".join(f"{words}: {said}" for words, said in wrong.items())


# What each of them answers in a home where nothing was done yet: the exit code of the guide.
ASKED = {
    "devices": 0,
    "gateway": 6,
    "gateway tokens": 0,
    "gateway hooks": 0,
    "gateway questions": 0,
    "gateway whatsapp status": 0,
    "acp": 6,
    "review last": 2,
    "costs": 0,
    "history": 0,
    "history --changes": 0,
    "sessions": 0,
    "import": 0,
    "import home": 0,
    "hooks": 0,
    "external": 0,
    "flags": 0,
    "learn": 0,
    "away": 0,
    "away status": 0,
    "daemon": 0,
    "daemon status": 0,
    "sandbox": 0,
    "places list": 0,
    "models": 0,
    "key status nothing": 0,
    "jobs": 0,
    "cron": 0,
    "plugins": 0,
    "plugins review": 0,
    "evolve": 0,
    "evolve costs": 0,
    "restore --last-good": 0,
    "doctor --no-servers": 0,
    "eval experiment e1": 6,
    "eval pilot a1": 6,
    "eval compare a b": 2,
    "overlay": 6,
    "overlay begin --yes": 6,
    "overlay export --all --to new --name A --mail a@example.org": 6,
    "plugin bundle": 0,
    "plugin bundle skill.notes --to new --license MIT": 6,
    "rewind last": 2,
    "models check nobody/none": 2,
    "models tokens nobody/none": 2,
    "bench model nobody/none": 2,
    "grow --writer /nowhere/x": 2,
    "plugin try templates/organs/toolpack_template hello": 2,
}


def test_what_a_command_says_in_a_new_home(computer: Computer, tmp_path: Path) -> None:
    """Each one works with the files of the release alone: no text of Node or of Python about a file
    that is missing, and the exit code that the guide names."""
    work = project(tmp_path / "έργο")
    home = short_home() / "home"
    env = {**computer.environment, "APP_HOME": str(home)}
    wrong = {}
    for words, code in ASKED.items():
        done = computer.run(*words.split(), env=env, cwd=work)
        said = done.stdout + done.stderr
        if done.returncode != code or BROKEN.search(said) or not said.strip():
            wrong[words] = (done.returncode, said[-600:])
    assert wrong == {}, "\n".join(f"{words}: {said}" for words, said in wrong.items())
    # Whatever they have made there goes with a removal of the data.
    made = {path.name for path in home.iterdir()}
    assert made and made <= set(manifest()["home"]["names"]), made
