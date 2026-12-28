"""The walk through the README in a new clone, as somebody takes it who has nothing else (R12).

The blocks run in their order, each in the folder of the clone. An alias of an earlier block stays,
as it does in the terminal of a person. What a block shows is compared with what comes. A block of
commands that need a model or a person is compared with the help of the program in the clone.

The kernel for a person keeps keys in the keychain, so it is built and never started: the one for
tests lies in its place before the next block begins.
"""

from __future__ import annotations

import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from time import monotonic

from doc_check.blocks import find_blocks
from doc_check.brand import BRAND, REPO
from doc_check.commands import check_help
from doc_check.home import TEST_KERNEL, execute
from doc_check.model import SHELL, Block, Problem
from doc_check.runs import Terms, result_problems, terms_of
from doc_check.wall import walled

SETUP = "scripts/setup.sh"
BUILD = "cargo build --locked"
# The installation and the build take minutes; a block says itself when it needs more than this.
LONG, SHORT = 3600.0, 120.0
# What the caches of a checkout are called in scripts/env.sh. The build output is not one of them.
CACHES = ("cargo", "pnpm-store", "pnpm-cache", "pnpm-state", "npm-cache", "uv")
PROGRAMS = ("harness-kernel", "harness-sandbox-bridge", "harness-code")


@dataclass(frozen=True)
class Step:
    """One block with the script that runs for it, and the lines of it that do not run."""

    block: Block
    script: str
    left_out: list[str] = field(default_factory=list)


def scripts_of(path: str, text: str, build: bool) -> list[Step]:
    """Each shell block as a script. Nothing is downloaded, so the installation is told so.

    The walk begins with the block of the installation. What the text shows before it comes last,
    because nobody can run it earlier.
    """
    steps: list[Step] = []
    aliases: list[str] = []
    blocks = [block for block in find_blocks(path, text)[0] if block.language in SHELL]
    start = next((at for at, block in enumerate(blocks) if SETUP in block.body), 0)
    for block in blocks[start:] + blocks[:start]:
        lines = block.body.splitlines()
        left_out = [line for line in lines if BUILD in line and not build]
        kept = [line for line in lines if line not in left_out]
        said = [
            line.replace(SETUP, f"{SETUP} --offline", 1) if line.startswith(SETUP) else line
            for line in kept
        ]
        steps.append(Step(block, "\n".join([*aliases, *said]), left_out))
        aliases += [line for line in lines if line.startswith("alias ")]
    body = "\n".join(step.block.body for step in steps)
    for needed in (SETUP, BUILD):
        if needed not in body:
            raise ValueError(f"{path} has no line with {needed}, so nobody can install from it")
    return steps


def commands_of(step: Step) -> list[str]:
    return [line for line in step.block.body.splitlines() if line.strip()]


def walk(path: str, text: str, clone: Path, home: Path, build: bool) -> list[Problem]:
    """Runs the blocks one after the other and says how long each took. One that fails ends it."""
    for step in scripts_of(path, text, build):
        block, began = step.block, monotonic()
        for line in step.left_out:
            print(f"left out: {line}", flush=True)
        if block.kind == "help":
            program = ["node", str(clone / "packages" / "cli" / "src" / "bin.ts")]
            found = check_help(block.body, program, home, BRAND["command"])
        else:
            terms = Terms() if block.kind == "reason" else terms_of(block.arg)
            if isinstance(terms, str):
                return [Problem(path, block.line, f"the marker does not know {terms}")]
            limit = terms.timeout or (LONG if block.kind == "reason" else SHORT)
            script = f"shopt -s expand_aliases\n{step.script}"
            argv = ["bash", "-e", "-o", "pipefail", "-c", script]
            # The installation needs the caches of this checkout. Every other block needs the clone.
            if block.kind != "reason":
                argv = walled(argv, home, [clone])
            result = execute(argv, home, limit, clone)
            print(result.output, flush=True)
            if BUILD in block.body:
                take_kernel(clone)
            found = result_problems(block, terms, result, limit)
        end, took = "failed" if found else "ok", round(monotonic() - began)
        print(f"{end}: {path}:{block.line} ({block.kind}), {took} s", flush=True)
        if found:
            return [Problem(path, block.line, words) for words in found]
    return []


def make_clone(folder: Path) -> str:
    """Clones the last commit of this checkout, with its caches of packages. Says which commit."""
    ask = ["git", "-C", str(REPO), "rev-parse", "--path-format=absolute"]
    common = subprocess.run(
        [*ask, "--git-common-dir"], capture_output=True, text=True, check=True
    ).stdout.strip()
    subprocess.run(["git", "clone", "--quiet", "--shared", str(REPO), str(folder)], check=True)
    cache = folder / ".cache"
    cache.mkdir(exist_ok=True)
    for name in CACHES:
        shared = Path(common).parent / ".cache" / name
        if shared.is_dir():
            (cache / name).symlink_to(shared)
    return subprocess.run(
        ["git", "-C", str(folder), "log", "-1", "--format=%h"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def take_kernel(folder: Path) -> None:
    """Puts the kernel for tests where the build of the README leaves the one for a person."""
    release = folder / ".cache" / "target" / "release"
    release.mkdir(parents=True, exist_ok=True)
    for name in PROGRAMS:
        (release / name).unlink(missing_ok=True)
        (release / name).symlink_to(Path(TEST_KERNEL["HARNESS_KERNEL_BIN"]).with_name(name))
