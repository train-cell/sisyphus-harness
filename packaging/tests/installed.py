"""An installation and a home for a test: real commands, a real ledger, real kernels."""

from __future__ import annotations

import hashlib
import os
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from contents import command_name

from conftest import PACKAGING, ROOT, short_home

LIFECYCLE = PACKAGING / "lifecycle.py"
INSTALLER = PACKAGING / "installer.py"
CUT_OFF = PACKAGING / "tests" / "cut_off.py"
SCHEMAS = ROOT / "crates" / "harness-ledger" / "schema"
Archive = tuple[Path, Path]
PROGRAMS = "/usr/bin:/bin:/usr/sbin:/sbin"


@dataclass
class Life:
    """One computer of one person: a home folder, the program, its data and a folder for what is
    temporary. The names of the first two are long and Greek; a socket wants a short one."""

    person: Path
    place: Path
    app_home: Path
    temporary: Path

    @classmethod
    def begin(cls, tmp_path: Path) -> Life:
        person = tmp_path / "ο άνθρωπος"
        person.mkdir(parents=True)
        short = short_home()
        (short / "t").mkdir(mode=0o700)
        place = tmp_path / "εγκατάσταση με κενό" / "το πρόγραμμα"
        return cls(person, place, short / "δεδομένα μου", short / "t")

    def copy(self) -> Life:
        """The same computer once more, with other folders. The program and the data are copied, and
        the records that name a folder name the new one."""
        other = Life.begin(Path(tempfile.mkdtemp(prefix="copy", dir=self.person.parent)))
        shutil.copytree(self.place, other.place, symlinks=True)
        if self.app_home.exists():
            shutil.copytree(self.app_home, other.app_home, symlinks=True)
        receipt = other.place / "state" / "receipt.json"
        text = receipt.read_text(encoding="utf-8")
        receipt.write_text(text.replace(str(self.app_home), str(other.app_home)), encoding="utf-8")
        return other

    @property
    def ledger(self) -> Path:
        return self.app_home / "state" / "ledger.sqlite"

    @property
    def environment(self) -> dict[str, str]:
        return {
            "HOME": str(self.person),
            "PATH": os.environ["PATH"],
            "LANG": "en_US.UTF-8",
            "APP_HOME": str(self.app_home),
            "TMPDIR": str(self.temporary),
        }

    def run(self, script: Path, *words: object, cut: tuple[str, object] | None = None) -> Said:
        before = [] if cut is None else [str(CUT_OFF), cut[0], str(cut[1])]
        done = subprocess.run(
            [sys.executable, *before, str(script), *map(str, words)],
            capture_output=True,
            text=True,
            env=self.environment,
            check=False,
            cwd=self.person,
        )
        return Said(done.returncode, done.stdout, done.stderr)

    def install(self, archive: Archive) -> Said:
        words = ("--archive", archive[0], "--sums", archive[1], "--place", self.place)
        return self.run(INSTALLER, "install", *words)

    def upgrade(
        self, archive: Archive, *words: object, cut: tuple[str, object] | None = None
    ) -> Said:
        named = ("--place", self.place, "--archive", archive[0], "--sums", archive[1])
        return self.run(LIFECYCLE, "upgrade", *named, *words, cut=cut)

    def rollback(self, *words: object, cut: tuple[str, object] | None = None) -> Said:
        return self.run(LIFECYCLE, "rollback", "--place", self.place, *words, cut=cut)

    def uninstall(self, *words: object) -> Said:
        return self.run(INSTALLER, "uninstall", "--place", self.place, *words)

    def version(self, link: str = "current") -> str | None:
        path = self.place / link
        return path.resolve().name if path.is_symlink() else None

    def kernel(self, *words: str) -> list[str]:
        program = self.place / "current" / "bin" / "harness-kernel"
        store = ("--secret-store", "vault")
        return [str(program), "--app-home", str(self.app_home), *store, *words]

    def open_home(self) -> None:
        """The installed kernel opens the home, as the first command of a person would, and ends."""
        done = subprocess.run(
            self.kernel("--stop-when-stdin-closes"),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
        assert done.returncode == 0, done.stderr

    def works(self, session: str) -> None:
        """The person does something that is only in the ledger."""
        with sqlite3.connect(self.ledger) as db:
            add_session(db, session)
        db.close()

    def sessions(self, ledger: Path | None = None) -> set[str]:
        db = sqlite3.connect((ledger or self.ledger).as_uri() + "?mode=ro", uri=True)
        try:
            return {str(row[0]) for row in db.execute("SELECT session_id FROM sessions")}
        finally:
            db.close()

    def copies(self, word: str = "") -> list[Path]:
        return sorted((self.app_home / "state").glob(f"ledger-{word}*"))

    def files(self) -> dict[str, str]:
        """Every file of the program and of the data, with its content, and every link."""
        found = {}
        for folder in (self.place, self.app_home, self.person):
            for path in folder.rglob("*"):
                if path.is_symlink():
                    found[str(path)] = f"link to {path.readlink()}"
                elif path.is_file():
                    found[str(path)] = hashlib.sha256(path.read_bytes()).hexdigest()
                else:
                    found[str(path)] = "folder"
        return found


@dataclass(frozen=True)
class Said:
    code: int
    out: str
    err: str


@dataclass(frozen=True)
class Computer:
    life: Life
    version: Path

    @property
    def environment(self) -> dict[str, str]:
        """No Node and no Python of the checkout is on the path: the installation has its own. The
        folder for what is temporary is the one of the system, because the demo puts a home with a
        socket there, and the name of a socket has to be short."""
        return {**self.life.environment, "PATH": PROGRAMS, "TMPDIR": tempfile.gettempdir()}

    def command(self, *words: str) -> list[str]:
        return [str(self.life.place / "current" / "bin" / command_name()), *words]

    def run(
        self, *words: str, env: dict[str, str] | None = None, cwd: Path | None = None
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            self.command(*words),
            capture_output=True,
            text=True,
            env=env or self.environment,
            cwd=cwd or self.life.person,
            timeout=300,
            check=False,
        )


def add_session(db: sqlite3.Connection, session: str) -> None:
    db.execute(
        "INSERT INTO sessions (session_id, surface, mode, model_profile, status, created_at,"
        " updated_at) VALUES (?, 'tui', 'ask', 'test', 'idle', '2026-12-26T00:00:00Z',"
        " '2026-12-26T00:00:00Z')",
        (session,),
    )


def old_ledger(life: Life, schema: int, session: str) -> None:
    """The ledger of a program that knew the migrations up to `schema`: the same files of the
    schema, applied and recorded as the kernel does it (`migrate::run`). No kernel of then is at
    hand here; the trace names the run with the one of the tag `m2-build`."""
    state = life.ledger.parent
    state.mkdir(mode=0o700, parents=True)
    life.app_home.chmod(0o700)
    db = sqlite3.connect(life.ledger, isolation_level=None)
    try:
        db.execute("PRAGMA journal_mode = WAL")
        db.executescript(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL,"
            " sha256 TEXT NOT NULL, applied_utc TEXT NOT NULL);"
        )
        for path in sorted(SCHEMAS.glob("*.sql")):
            number, _, name = path.stem.partition("_")
            # By the number and not by the place in the list: some numbers were passed over.
            if int(number) > schema:
                continue
            text = path.read_text(encoding="utf-8")
            db.executescript(text)
            digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
            row = (int(number), name, digest, "2026-12-01T00:00:00.000Z")
            db.execute("INSERT INTO schema_migrations VALUES (?, ?, ?, ?)", row)
        add_session(db, session)
    finally:
        db.close()
    life.ledger.chmod(0o600)
    _say_created(life)


def put_ledger(life: Life, data: bytes) -> None:
    """A home with this ledger, as the program that wrote it has left it."""
    life.app_home.mkdir(mode=0o700)
    life.ledger.parent.mkdir(mode=0o700)
    life.ledger.write_bytes(data)
    life.ledger.chmod(0o600)
    _say_created(life)


def _say_created(life: Life) -> None:
    created = life.ledger.parent / "created"
    created.write_text("created 2026-12-01T00:00:00.000Z\n", encoding="utf-8")
    created.chmod(0o600)


def newest(ledger: Path) -> int:
    db = sqlite3.connect(ledger.as_uri() + "?mode=ro", uri=True)
    try:
        return int(db.execute("SELECT max(version) FROM schema_migrations").fetchone()[0])
    finally:
        db.close()


@contextmanager
def running_kernel(life: Life, *words: str) -> Iterator[None]:
    """The installed kernel at work on the home. It ends with this block, however the block ends."""
    kernel = subprocess.Popen(
        life.kernel("--stop-when-stdin-closes", *words),
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        socket = life.app_home / "run" / "kernel.sock"
        until = time.monotonic() + 60
        while not socket.exists() and kernel.poll() is None and time.monotonic() < until:
            time.sleep(0.02)
        assert socket.exists() and kernel.poll() is None, "the kernel did not start"
        yield
    finally:
        kernel.communicate(timeout=60)


@contextmanager
def stopped(life: Life, script: Path, step: int, *words: object) -> Iterator[subprocess.Popen[str]]:
    """A command that stands still before its step number `step`. Killed when the block ends, if
    nobody has told it to go on."""
    command = [sys.executable, str(CUT_OFF), "stop", str(step), str(script), *map(str, words)]
    held = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=life.environment,
        cwd=life.person,
    )
    try:
        assert held.stdout is not None and held.stderr is not None
        line = held.stdout.readline().strip()
        assert line.startswith("before "), held.stderr.read()
        yield held
    finally:
        if held.poll() is None:
            held.send_signal(signal.SIGKILL)
            held.communicate(timeout=60)


def steps_of(life: Life, script: Path, *words: object) -> list[str]:
    """The steps of a whole run, that is made for this and changes the life that it gets."""
    listed = life.person / "steps.txt"
    done = life.run(script, *words, cut=("list", listed))
    assert done.code == 0, done.err
    return listed.read_text(encoding="utf-8").splitlines()
