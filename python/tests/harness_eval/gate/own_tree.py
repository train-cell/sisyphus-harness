"""An installation of its own, as small as a test needs it: the judges and the rules of this tree,
and open suites with a few questions. The gate that is started there reads its tasks there, as the
real one does, so nothing has to be named to it."""

from __future__ import annotations

import os
import shutil
from pathlib import Path

from harness_eval.graders.frozen import freeze
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

OURS = ("python/harness_eval", "python/harness_protocol", "policy", "defaults")
# As the kernel starts it (crates/harness-kernel/src/own_program.rs).
FLAGS = ("-I", "-S", "-B", "-X", "pycache_prefix=/dev/null", "-X", "utf8")


class Tree:
    """`write` puts the tasks of an open suite into its folder."""

    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        for name in OURS:
            without = shutil.ignore_patterns("__pycache__")
            shutil.copytree(REPO_ROOT / name, self.root / name, ignore=without)
        (self.root / ".venv").symlink_to(REPO_ROOT / ".venv")
        self.open_suites = (self.root / "evals" / "dev", self.root / "evals" / "frozen")

    def freeze(self) -> None:
        freeze(self.root, confirm=True)

    def with_kit(self) -> Path:
        """The kit for plugins too: a copy of its files, with the packages of this tree."""
        ours, own = REPO_ROOT / "packages/organ-sdk", self.root / "packages/organ-sdk"
        shutil.copytree(ours / "src", own / "src")
        for name in ("node_modules", "package.json"):
            (own / name).symlink_to(ours / name)
        return own / "src"

    @property
    def gate(self) -> list[str]:
        """The command with which its kernel starts its gate."""
        start = [str(self.root / ".venv/bin/python"), *FLAGS]
        return [*start, str(self.root / "python/harness_eval/alone.py"), "harness_eval.gate"]

    def kernel(self) -> Path:
        """The same program under another path, and no new one: a kernel starts the gate of the
        installation in which it lies. The programs that tests use beside it lie there too."""
        built, place = kernel_binary(), self.root / ".cache/target/debug"
        if not place.exists():
            place.mkdir(parents=True)
            beside = ("store-probe", "exam-probe", "word-probe")
            for program in (built, *map(built.with_name, beside)):
                os.link(program, place / program.name)
        return place / built.name
