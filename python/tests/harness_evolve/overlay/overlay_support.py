"""A small repository of a person, with real git and real files."""

from __future__ import annotations

import base64
import json
import os
import signal
import subprocess
import sys
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from pathlib import Path

import pytest
from harness_eval.core.objects import Git
from harness_evolve.overlay.journal import JOURNAL, Move, Ref
from harness_evolve.overlay.names import BASE, BRANCH, TIP
from harness_evolve.overlay.paths import FOLDER
from harness_evolve.overlay.standing import look
from tests.harness_eval.core.core_support import PERSON, Checkout
from tests.harness_evolve.core.core_bench import CoreBench, small_checkout

# What a file is: text, bytes, `#!` for a program, a link, or None when it goes away.
What = str | bytes | tuple[str, str] | None
REFUSED = "refused"
# The name of a file that somebody writes right after the switch has begun.
WRITES = "KILLED_WRITES"
# The home of a kernel to which the program is connected meanwhile, as each command is.
KERNEL = "KILLED_KERNEL"
REPO = Path(__file__).resolve().parents[4]
DRIVER = REPO / "packages/cli/test/tui/support/pseudo-terminal.py"


def program(text: str) -> tuple[str, str]:
    return ("program", text)


def link(to: str) -> tuple[str, str]:
    return ("link", to)


@dataclass
class Repo:
    root: Path

    @classmethod
    def made(cls, root: Path, files: Mapping[str, What]) -> Repo:
        root.mkdir(parents=True)
        repo = cls(root.resolve())
        repo.git.ask("init", "-q", "-b", "main")
        repo.commit(files, "η αρχή")
        return repo

    @property
    def git(self) -> Git:
        return Git(self.root, **PERSON)

    def put(self, files: Mapping[str, What]) -> None:
        for path, what in files.items():
            place = self.root / path
            if what is None:
                place.unlink()
                while place.parent != self.root and not any(place.parent.iterdir()):
                    place = place.parent
                    place.rmdir()
        for path, what in files.items():
            place = self.root / path
            if what is None:
                continue
            place.parent.mkdir(parents=True, exist_ok=True)
            if isinstance(what, tuple) and what[0] == "link":
                place.unlink(missing_ok=True)
                place.symlink_to(what[1])
                continue
            is_program = isinstance(what, tuple)
            text = what[1] if isinstance(what, tuple) else what
            place.write_bytes(text if isinstance(text, bytes) else text.encode())
            place.chmod(0o755 if is_program else 0o644)

    def commit(self, files: Mapping[str, What], message: str = "μια αλλαγή") -> str:
        gone = [path for path, what in files.items() if what is None]
        self.put(files)
        if gone:
            # A disk that does not tell `a` from `A` would show the old name for ever.
            self.git.ask("rm", "-q", "--cached", "--", *gone)
        self.git.ask("-c", "core.ignorecase=false", "add", "-A")
        self.git.ask("commit", "-q", "-m", message)
        return self.git.commit()

    def beside(self, files: Mapping[str, What], message: str = "η έκδοση") -> str:
        """A commit after this one, while the checkout stays where it is."""
        here, branch = self.git.commit(), self.git.line("symbolic-ref", "--short", "HEAD")
        self.git.ask("switch", "-q", "--detach")
        made = self.commit(files, message)
        self.git.ask("switch", "-q", branch)
        assert self.git.commit() == here
        return made

    def on_disk(self) -> dict[str, tuple[str, bytes]]:
        """Every file but those of git, with its kind and its bytes."""
        found = {}
        for folder, folders, names in os.walk(self.root):
            if ".git" in folders:
                folders.remove(".git")
            for name in [*names, *(one for one in folders if (Path(folder) / one).is_symlink())]:
                place = Path(folder) / name
                path = place.relative_to(self.root).as_posix()
                if place.is_symlink():
                    found[path] = ("link", os.fsencode(place.readlink()))
                else:
                    kind = "program" if place.stat().st_mode & 0o100 else "file"
                    found[path] = (kind, place.read_bytes())
        return found

    def is_whole(self, commit: str, branch: str, state: Path) -> None:
        """Files, index and branch are those of this commit, and nothing of the way is left."""
        seen = look(self.root)
        assert (seen.commit, seen.branch, seen.changed, seen.beside) == (commit, branch, (), ())
        assert self.git.line("status", "--porcelain") == ""
        assert not (self.root / FOLDER).exists()
        assert not (state / JOURNAL).exists()
        assert not list(self.root.rglob("*before-overlay*"))


def to_overlay(old: str, new: str) -> Move:
    """As `begin` with a first commit does it: the branch and its base appear."""
    return Move("begin", old, new, (Ref(TIP, None, new), Ref(BASE, None, old)), BRANCH)


def killed_words(
    step: int, repo: Repo, state: Path, wanted: Move | None, number: signal.Signals
) -> list[str]:
    words = [str(step), str(int(number)), str(repo.root), str(state)]
    if wanted is not None:
        words.append(json.dumps(asdict(wanted)))
    return [sys.executable, "-m", "tests.harness_evolve.overlay.killed", *words]


def killed_at(
    step: int,
    repo: Repo,
    state: Path,
    wanted: Move | None,
    number: signal.Signals = signal.SIGKILL,
    writes: str | None = None,
    kernel: Path | None = None,
) -> bool:
    """The same work in a program of its own, which gets this signal at this step. False when it
    came to its end before. `writes`: a file that somebody writes in the middle of it. `kernel`: the
    home of one that it is connected to."""
    more = {WRITES: writes, KERNEL: kernel and str(kernel)}
    done = subprocess.run(
        killed_words(step, repo, state, wanted, number),
        cwd=REPO / "python",
        env={**os.environ, **{name: value for name, value in more.items() if value is not None}},
        capture_output=True,
        text=True,
        check=False,
    )
    is_refused = done.returncode == 1 and done.stderr.splitlines()[-1].startswith(REFUSED)
    assert done.returncode in (0, -number) or is_refused, done.stderr
    return done.returncode == -number


def an_installation(folders: pytest.TempPathFactory) -> Checkout:
    """A copy of this program, with a history of its own. Git does not know the links that the copy
    has instead of libraries, and a real installation has folders there."""
    made = small_checkout(folders.mktemp("overlay") / "installation")
    ignored = ".venv\n.cache\nnode_modules\n"
    (made.root / ".git/info/exclude").write_text(ignored, encoding="utf-8")
    return made


def typed(bench: CoreBench, *words: str, language: str = "el_GR.UTF-8") -> tuple[int, str]:
    """What a person reads after typing this. The command line is the one of the copy: `overlay`
    works in the checkout out of which it runs."""
    done = ran(bench, *words, language=language)
    return done.returncode, " ".join(f"{done.stdout} {done.stderr}".split())


def ran(bench: CoreBench, *words: str, language: str) -> subprocess.CompletedProcess[str]:
    root = bench.checkout.root
    env = {**os.environ, "APP_HOME": str(bench.desk.home), "LANG": language, "LC_ALL": ""}
    program = [str(root / ".venv/bin/node"), str(root / "packages/cli/src/bin.ts"), *words]
    return subprocess.run(
        program, cwd=bench.folder, env=env, capture_output=True, text=True, check=False
    )


def at_terminal(
    bench: CoreBench, words: tuple[str, ...], *answers: tuple[str, str]
) -> tuple[int, str]:
    """A person at a real pseudo terminal, who answers each question when it stands there."""
    root = bench.checkout.root
    program = [str(root / ".venv/bin/node"), str(root / "packages/cli/src/bin.ts")]
    env = {name: value for name, value in os.environ.items() if name != "CI"}
    env |= {"APP_HOME": str(bench.desk.home), "LANG": "el_GR.UTF-8", "LC_ALL": "", "TERM": "xterm"}
    env["NO_COLOR"] = "1"
    with subprocess.Popen(
        [sys.executable, str(DRIVER), "200", "50", *program, *words],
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
