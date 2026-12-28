"""This repository as an installation of its own, with a history of its own, so that a test can put
mistakes into it. It has every file but the tests, which would make each check an hour long."""

from __future__ import annotations

import os
import re
import shutil
from collections.abc import Mapping
from pathlib import Path
from typing import Final

from harness_eval.core.check import Check
from harness_eval.core.finding import Finding
from harness_eval.core.objects import FILE, Git
from harness_eval.core.room import Change, File, Room
from harness_eval.core.wall import Tools
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

_TEST: Final = re.compile(
    r"packages/[^/]+/test/.*\.test\.ts|apps/.*\.(?:spec|test)\.tsx?"
    r"|(?:python|scripts)/tests/.*test_[^/]*\.py|crates/[^/]+/tests/[^/]+\.rs"
    # These only the full check runs.
    r"|(?:packaging|docs/guides/check)/tests/(?:.*/)?test_[^/]*\.py|apps/desktop/[^/]+/tests/[^/]+\.rs"
    # It gives the tests beside it what a test file has.
    r"|python/tests/harness_evolve/radar/conftest\.py"
)
# Everything but what the installation has fetched and built.
OF_THE_CODE: Final = (".", ":!.venv", ":!.cache", ":(exclude,glob)**/node_modules")
PERSON: Final = {
    "GIT_AUTHOR_NAME": "test",
    "GIT_AUTHOR_EMAIL": "test@example.com",
    "GIT_COMMITTER_NAME": "test",
    "GIT_COMMITTER_EMAIL": "test@example.com",
}


def shared_cache() -> Path:
    common = Git(REPO_ROOT).line("rev-parse", "--path-format=absolute", "--git-common-dir")
    return Path(common).parent / ".cache"


# stands in: the installation of a person, which no test may change. Everything in it is real: the
# files of this repository, its history, its libraries and its kernel.
class Checkout:
    """`keep` names the tests that are in it, `files` what it has beside or instead, and `without`
    the folders that it has not."""

    def __init__(
        self,
        root: Path,
        *,
        keep: tuple[str, ...] = (),
        files: Mapping[str, str] | None = None,
        without: tuple[str, ...] = (),
    ) -> None:
        self.root = root.resolve()
        listed = Git(REPO_ROOT).ask("ls-files", "-z", "--cached", "--others", "--exclude-standard")
        for name in map(os.fsdecode, listed.split(b"\0")[:-1]):
            is_left_out = _TEST.fullmatch(name) and name not in keep
            if is_left_out or name.startswith(without or "\0") or not (REPO_ROOT / name).is_file():
                continue
            place = self.root / name
            place.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(REPO_ROOT / name, place)
        for name, text in (files or {}).items():
            self.write(name, text)
        self.commit()
        # First the folders below: a link at the top would lead into the real installation.
        owners = [path.parent.relative_to(self.root) for path in self.root.glob("*/*/package.json")]
        for owner in [*owners, Path()]:
            if (REPO_ROOT / owner / "node_modules").is_dir():
                (self.root / owner / "node_modules").symlink_to(REPO_ROOT / owner / "node_modules")
        (self.root / ".venv").symlink_to(REPO_ROOT / ".venv")
        built = self.root / ".cache/target/debug"
        built.mkdir(parents=True)
        kernel = kernel_binary()
        beside = ("harness-code", "store-probe", "exam-probe", "word-probe")
        for program in (kernel, *map(kernel.with_name, beside)):
            os.link(program, built / program.name)
        (self.root / ".cache/cargo").symlink_to(shared_cache() / "cargo")

    def write(self, name: str, text: str) -> None:
        place = self.root / name
        place.parent.mkdir(parents=True, exist_ok=True)
        place.write_text(text, encoding="utf-8")

    def commit(self) -> str:
        git = Git(self.root, **PERSON)
        if not (self.root / ".git").exists():
            git.ask("init", "-q", "-b", "main")
        git.ask("add", "-A", "-f", "--", *OF_THE_CODE)
        git.ask("commit", "-q", "-m", "the state of this test")
        return git.commit()

    def commit_now(self) -> str:
        return Git(self.root).commit()

    def has_changes(self) -> bool:
        return bool(Git(self.root).ask("status", "--porcelain", "--", *OF_THE_CODE))

    @property
    def kernel(self) -> Path:
        return self.root / ".cache/target/debug/harness-kernel"

    def room(self, place: Path) -> Room:
        place.mkdir(mode=0o700, exist_ok=True)
        return Room(self.root, place, Tools(self.root, self.kernel.parent, self.root / ".cache"))

    def file(self, name: str) -> File:
        """A file as it stands in the base."""
        return File((self.root / name).read_bytes(), FILE)

    def judge(self, place: Path, old: Change, new: Change, limit_s: float = 1800) -> Finding:
        return Check(self.room(place), old, new, limit_s).run()


def text(words: str) -> File:
    return File(words.encode("utf-8"), FILE)


def wrong_in(found: Finding) -> dict[str, str]:
    """The checks that did not pass, with their reasons."""
    return {check["id"]: check["detail"] for check in found.checks if not check["ok"]}
