"""Generates private and sealed evaluation tasks from parametrized families, with a secret seed.

Output goes to $APP_HOME/evals/<split>/tasks/<id>, split private or sealed. Folders are mode 0700
and live outside any git checkout. The seed is read from a file that no other user can read
(mode 0600 or stricter); it is never printed or written into a task. The same seed and count give
the same bytes; another seed gives other tasks. Every batch passes the self-test before it is
copied into place. Nothing generated is named after the repository, and nothing is written into it.
The two splits have families of their own, in `families_private.py` and `families_sealed.py`.

Usage:
    APP_HOME=/absolute/path python evals/generator/generate.py --split private \
        --count 12 --seed-file PATH
"""

from __future__ import annotations

import argparse
import os
import shutil
import stat
import sys
import tempfile
from collections.abc import Mapping
from pathlib import Path

import families_private
import families_sealed
from harness_eval.drafts import Draft, Families, digest
from harness_eval.graders.authoring import write_task
from harness_eval.graders.selftest import self_test
from harness_eval.graders.spec import load_task

REPO_ROOT = Path(__file__).resolve().parents[2]
MIN_SEED_BYTES = 32
DIR_MODE = 0o700
SEED_FILE_LIMIT = 0o077  # group and other bits must be clear


class GenerateError(RuntimeError):
    """The generator refused or could not finish. The message starts with ERR_GENERATOR_."""


# No family may stand in both: what a candidate was chosen by must not confirm it (plan §11.2).
FAMILIES: Mapping[str, Families] = {
    "private": families_private.FAMILIES,
    "sealed": families_sealed.FAMILIES,
}


def build_drafts(seed: bytes, count: int, split: str = "private") -> list[Draft]:
    """The drafts of one batch. Each split has its own families, and it is part of the digest."""
    if count < 1:
        raise GenerateError("ERR_GENERATOR_COUNT: the count must be at least 1")
    base = digest(seed, "split", split).encode("utf-8")
    drafts = []
    for index in range(count):
        build = FAMILIES[split][index % len(FAMILIES[split])]
        drafts.append(build(base, index))
    return drafts


def _inside_checkout(path: Path, repo_root: Path) -> bool:
    resolved = path.resolve()
    root = repo_root.resolve()
    if resolved == root or root in resolved.parents:
        return True
    return any((ancestor / ".git").exists() for ancestor in (resolved, *resolved.parents))


def read_seed(seed_file: Path) -> bytes:
    try:
        info = seed_file.stat()
    except OSError as error:
        raise GenerateError(
            f"ERR_GENERATOR_SEED: the seed file cannot be read: {error.strerror}"
        ) from error
    if stat.S_IMODE(info.st_mode) & SEED_FILE_LIMIT:
        raise GenerateError(
            "ERR_GENERATOR_SEED: the seed file must be readable by its owner only (mode 0600)"
        )
    seed = seed_file.read_bytes().strip()
    if len(seed) < MIN_SEED_BYTES:
        raise GenerateError(f"ERR_GENERATOR_SEED: the seed needs at least {MIN_SEED_BYTES} bytes")
    return seed


def generate(
    app_home: Path, seed_file: Path, split: str, count: int, repo_root: Path = REPO_ROOT
) -> list[str]:
    """Write count private or sealed tasks under app_home. Returns the new task ids."""
    if split not in FAMILIES:
        raise GenerateError(f"ERR_GENERATOR_SPLIT: the split must be one of {', '.join(FAMILIES)}")
    if not app_home.is_absolute():
        raise GenerateError("ERR_GENERATOR_APP_HOME: APP_HOME must be an absolute path")
    split_root = app_home / "evals" / split
    target = split_root / "tasks"
    if _inside_checkout(target, repo_root):
        raise GenerateError(
            "ERR_GENERATOR_CHECKOUT: the target is inside a git checkout; choose a folder outside "
            "it"
        )
    seed = read_seed(seed_file)
    drafts = build_drafts(seed, count, split)
    ids = [draft["id"] for draft in drafts]
    if any((target / task_id).exists() for task_id in ids):
        raise GenerateError(
            "ERR_GENERATOR_EXISTS: a generated task with this id exists; nothing is overwritten"
        )
    with tempfile.TemporaryDirectory(prefix="harness-gen-") as scratch:
        staged = Path(scratch) / "evals" / split / "tasks"
        for draft in drafts:
            write_task(staged / draft["id"], draft)
        tasks = [load_task(staged / task_id) for task_id in ids]
        family = {task.id: task.family for task in tasks}
        failing = [trial for trial in self_test(tasks) if not trial.passed]
        if failing:
            # A tool that is missing here fails every task that wants it and says nothing about it.
            reasons = dict.fromkeys(why for trial in failing for why in trial.could_not_run)
            why = f" ({'; '.join(list(reasons)[:2])[:200]})" if reasons else ""
            raise GenerateError(
                f"ERR_GENERATOR_SELF_TEST: {len(failing)} generated task(s) fail their self-test"
                f"{why}: " + ", ".join(family[trial.task_id] for trial in failing)
            )
        for directory in (app_home / "evals", split_root, target):
            directory.mkdir(parents=True, exist_ok=True)
            directory.chmod(DIR_MODE)
        for task_id in ids:
            shutil.copytree(staged / task_id, target / task_id)
            for folder in (target / task_id, *(target / task_id).rglob("*")):
                if folder.is_dir():
                    folder.chmod(DIR_MODE)
    return ids


def main(argv: list[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    environment = os.environ if env is None else env
    parser = argparse.ArgumentParser(description="Generate private or sealed evaluation tasks.")
    parser.add_argument("--split", required=True, choices=[*FAMILIES])
    parser.add_argument("--count", type=int, default=6)
    parser.add_argument("--seed-file", type=Path, required=True)
    args = parser.parse_args(argv)
    home = environment.get("APP_HOME", "")
    if not home:
        print(
            "generate: could not run: ERR_GENERATOR_APP_HOME: set APP_HOME to a folder "
            "outside the checkout",
            file=sys.stderr,
        )
        return 2
    try:
        ids = generate(Path(home), args.seed_file, args.split, args.count)
    except GenerateError as error:
        print(f"generate: could not run: {error}", file=sys.stderr)
        return 2
    print(f"generated {len(ids)} {args.split} task(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
