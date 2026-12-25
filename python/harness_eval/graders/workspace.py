"""Start states, answers applied to a copy, what changed, and what cannot be read.

Paths of answers are relative and checked: no absolute path, no `..`, no backslash. A symbolic
link is never followed; it is reported as a change of its own.
"""

from __future__ import annotations

import errno
import hashlib
import os
import shutil
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from harness_eval.graders.model import Answer, Change, TaskSpec


def safe_relpath(text: str) -> str:
    """Return the path when it is a plain relative path, else raise ERR_TASK_SPEC_PATH."""
    parts = text.split("/")
    if "\\" in text or "\x00" in text or any(part in ("", ".", "..") for part in parts):
        raise ValueError(f"ERR_TASK_SPEC_PATH: {text!r} is not a plain relative path")
    return text


# The machine gave up here, whatever the work is: no room on the disk, no memory, a broken disk.
OF_THE_MACHINE = frozenset(
    {
        errno.EDQUOT,
        errno.EIO,
        errno.EMFILE,
        errno.ENFILE,
        errno.ENOMEM,
        errno.ENOSPC,
        errno.EROFS,
    }
)


class WorkError(RuntimeError):
    """The work cannot be read, copied or parsed as it was left. That is a failed answer (D16)."""


@contextmanager
def reading_the_work() -> Iterator[None]:
    """What stops a reader of the work lies in the work: its rights, names, depth or nesting. Only
    an error of the machine goes through as it is. Python gives up on code that is nested too
    deeply with a MemoryError or a RecursionError."""
    try:
        yield
    except (OSError, ValueError, MemoryError, RecursionError) as error:
        if isinstance(error, OSError) and error.errno in OF_THE_MACHINE:
            raise
        raise WorkError(f"the work cannot be read: {type(error).__name__}: {error}") from error


GIANT = 16 << 20
# The start states have under 200 lines. More code than this is no answer to such a task, and the
# parsers need far more time for each further line of a text that was made to be slow.
CODE_FILE_LIMIT = 128 << 10
CODE_LIMIT = 256 << 10
BUILD_PRODUCTS = frozenset({"__pycache__", ".pytest_cache", "node_modules", "target"})


def is_build_product(name: str) -> bool:
    """Build output never counts as a change of the arm and never reaches a test."""
    return name in BUILD_PRODUCTS or name.endswith(".pyc")


def _raise(error: OSError) -> None:
    raise error


def tree_entries(folder: Path) -> dict[str, str]:
    """Map every file and link below folder to its SHA-256, or to `link:<target>`.

    Build products are left out (see is_build_product). A pipe, a socket or a device is `special:`
    and is never opened: reading a pipe would wait forever. A file above 16 MiB is `giant:`. What
    cannot be read raises an OSError: a folder that is left out in silence could hide a change.
    """
    entries: dict[str, str] = {}
    for dirpath, dirnames, filenames in os.walk(folder, onerror=_raise, followlinks=False):
        dirnames[:] = [name for name in dirnames if not is_build_product(name)]
        filenames = [name for name in filenames if not is_build_product(name)]
        here, folders = Path(dirpath), set(dirnames)
        for name in [*dirnames, *filenames]:
            full = here / name
            rel = full.relative_to(folder).as_posix()
            if full.is_symlink():
                entries[rel] = "link:" + full.readlink().as_posix()
            elif name in folders:
                continue
            elif not full.is_file():
                entries[rel] = "special:"
            elif full.stat().st_size > GIANT:
                entries[rel] = "giant:"
            else:
                entries[rel] = hashlib.sha256(full.read_bytes()).hexdigest()
    return entries


TEST_FOLDERS = ("tests", "test")


def test_folders(task: TaskSpec) -> tuple[str, ...]:
    """The folders of the visible tests, such as `tests`."""
    found = set()
    for rel in task.tests:
        parts = rel.split("/")
        places = [index for index, part in enumerate(parts[:-1]) if part in TEST_FOLDERS]
        if places:
            found.add("/".join(parts[: places[0] + 1]))
    return tuple(sorted(found))


def is_new_test(task: TaskSpec, change: Change) -> bool:
    """A new file in a test folder: always allowed, never judged, and gone before the tests run."""
    folders = test_folders(task)
    return change.kind == "added" and change.path.startswith(tuple(f"{name}/" for name in folders))


def copy_work(task: TaskSpec, folder: Path, work: Path) -> None:
    """The copy that is judged: the files of the work, and the test folders of the start state.

    Only contents are copied. Rights and flags of the work stay behind, so the grader and the
    judged program can use the copy where the owner of the work could give himself the right.
    """
    tests = tuple(f"{name}/" for name in test_folders(task))
    work.mkdir()
    with reading_the_work():
        for rel, kind in tree_entries(folder).items():
            if rel.startswith(tests):
                continue
            if ":" in kind:
                raise WorkError(f"{rel} is no plain file: {kind}")
            (work / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(folder / rel, work / rel)
    for name in test_folders(task):
        shutil.copytree(task.root / "repo" / name, work / name)


def changes_between(start: dict[str, str], end: dict[str, str]) -> tuple[Change, ...]:
    """What differs, sorted by path: added, modified, deleted, a link, a special or a giant file."""
    changes: list[Change] = []
    for path in sorted(set(start) | set(end)):
        before, after = start.get(path), end.get(path)
        if after is None:
            changes.append(Change(path, "deleted"))
        elif after.startswith("link:"):
            changes.append(Change(path, "link"))
        elif after.startswith("special:"):
            changes.append(Change(path, "special"))
        elif after.startswith("giant:"):
            changes.append(Change(path, "giant"))
        elif before is None:
            changes.append(Change(path, "added"))
        elif before != after:
            changes.append(Change(path, "modified"))
    return tuple(changes)


def copy_start(task: TaskSpec, work: Path) -> None:
    """Copy the start state of a task into a new folder. Answers and cases stay out."""
    shutil.copytree(task.root / "repo", work, symlinks=True)


def apply_answer(work: Path, answer: Answer) -> None:
    """Apply deletes, then edits, then creates. A find text must occur exactly once."""
    for rel in answer.deletes:
        target = work / safe_relpath(rel)
        if not (target.is_file() or target.is_symlink()):
            raise ValueError(f"ERR_ANSWER_DELETE: {rel} does not exist")
        target.unlink()
    for edit in answer.edits:
        target = work / safe_relpath(edit.path)
        if not target.is_file():
            raise ValueError(f"ERR_ANSWER_FIND: {edit.path} does not exist")
        text = target.read_text(encoding="utf-8")
        count = text.count(edit.find)
        if count != 1:
            raise ValueError(f"ERR_ANSWER_FIND: {edit.find!r} occurs {count} times in {edit.path}")
        target.write_text(text.replace(edit.find, edit.replace, 1), encoding="utf-8")
    for creation in answer.creates:
        target = work / safe_relpath(creation.path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(creation.text, encoding="utf-8")
