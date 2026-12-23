"""The wall around judged code: a sandbox of the operating system.

Judged code runs, and is compiled, in a folder of its own below TMPDIR. Inside the wall it may write
only there. It may not read the homes, the temporary folders of others, this repository or the suite
of the task, it has no network, and it can start no other program where the system allows that rule.
A folder of a tool chain stays readable, also below a home.

macOS uses `sandbox-exec` with a list of what is refused, Linux uses `bwrap` with a list of what is
there at all. Before every grade a probe tries to read the right values of this very task. Only when
it fails, and could still read its own folder, does the receipt name a sandbox.
"""

from __future__ import annotations

import os
import pwd
import secrets
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

NONE, MACOS, LINUX = "none", "macos-sandbox-exec", "linux-bwrap"
SANDBOX_EXEC = Path("/usr/bin/sandbox-exec")
CAT = "/bin/cat"
PROBE_LIMIT_S = 60.0
REPOSITORY = Path(__file__).resolve().parents[3]
# Real paths. macOS resolves a link and every other name of a file before it asks for the rule.
MAC_PRIVATE = (
    "/Users",
    "/Volumes",
    "/private/tmp",
    "/private/var/tmp",
    "/private/var/root",
    "/private/var/folders",
)
LINUX_SYSTEM = ("/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/etc/alternatives")
LINUX_FILES = ("/etc/ld.so.cache", "/etc/localtime")


@dataclass(frozen=True)
class Tool:
    """A program of a language, by its real path, and the folder that holds all of its files."""

    program: Path
    folder: Path


@dataclass(frozen=True)
class Box:
    """`build` stands before a command that may start others, `alone` before judged code."""

    name: str
    build: tuple[str, ...] = ()
    alone: tuple[str, ...] = ()


def _text(path: Path | str) -> str:
    """A path as a text of the profile language."""
    escaped = str(path).replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def _places(kind: str, paths: Sequence[Path | str]) -> str:
    return " ".join(f"({kind} {_text(path)})" for path in dict.fromkeys(map(str, paths)))


def _above(paths: Sequence[Path]) -> list[Path]:
    return [folder for path in paths for folder in path.parents]


def mac_profile(run: Path, hidden: Sequence[Path], tools: Sequence[Path], alone: bool) -> str:
    """The last rule that fits a file wins. So a tool below a home is readable, the repository and
    the suite are not even then, and the folder of the run always is."""
    hidden_roots: list[Path | str] = [*MAC_PRIVATE, _home(), Path(tempfile.gettempdir()).resolve()]
    rules = [
        "(version 1)",
        "(allow default)",
        "(deny network*)",
        "(deny mach-lookup)",
        "(deny signal (target others))",
        # Of other processes it sees nothing: the arguments of the grader name the task, and the
        # environment of a program can hold a secret of the user.
        "(deny process-info*)",
        "(allow process-info* (target self))",
        '(deny sysctl-read (sysctl-name-prefix "kern.proc"))',
        "(deny mach-priv*)",
        f"(deny file-read* {_places('subpath', hidden_roots)})",
        f"(allow file-read* {_places('subpath', tools)})",
        f"(deny file-read* {_places('subpath', hidden)})",
        "(deny file-write*)",
        f'(allow file-read* file-write* (subpath {_text(run)}) (literal "/dev/null"))',
        # A program asks what each folder above its files is, and gets no list of what is in it.
        f"(allow file-read-metadata {_places('literal', _above([run, *tools]))})",
    ]
    if alone:
        rules.append("(deny process-fork)")
    return "".join(rules)


def linux_box(bwrap: str, run: Path, tools: Sequence[Path]) -> tuple[str, ...]:
    """Nothing is there but the system, the tools and the folder of the run."""
    args = [bwrap, "--unshare-all", "--die-with-parent", "--new-session"]
    for path in (*LINUX_SYSTEM, *LINUX_FILES, *tools):
        args += ["--ro-bind-try", str(path), str(path)]
    args += ["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"]
    return (*args, "--bind", str(run), str(run), "--")


def _home() -> Path:
    """The home of the user, also when HOME says something else, as in a run of the arena."""
    return Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()


def suite_of(task: Path) -> Path:
    """The folder that holds all tasks of the split, or the task itself when it stands alone."""
    task = task.resolve()
    return task.parent.parent if task.parent.name == "tasks" else task


def _readable(tool: Tool, hidden: Sequence[Path]) -> Path:
    """The folder of the tool chain. A program in `~/bin` must not open the whole home, so then only
    the program itself is readable."""
    closed = [_home(), *hidden]
    is_open = any(tool.folder == item or tool.folder in item.parents for item in closed)
    return tool.program if is_open else tool.folder


def _refuses(box: Box, run: Path, secret: Path) -> bool:
    """True when a program inside reads its own folder and not the right values of the task."""
    word = secrets.token_hex(8)
    (run / "probe").write_text(word, encoding="utf-8")
    for start in (box.build, box.alone):
        try:
            seen = subprocess.run(
                [*start, CAT, str(run / "probe"), str(secret)],
                cwd=run,
                env={},
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=PROBE_LIMIT_S,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            return False
        if seen.returncode == 0 or seen.stdout != word.encode():
            return False
    return True


def open_box(run: Path, task: Path, secret: Path, tool: Tool) -> Box:
    """The wall that works here and now for this run, or none. `run` is a real path."""
    # An installed package has no suite around it, but the library of Python.
    around = [REPOSITORY] if (REPOSITORY / "evals").is_dir() else []
    hidden = [*around, suite_of(task)]
    tools = [_readable(tool, hidden)]
    box = Box(NONE)
    if sys.platform == "darwin" and SANDBOX_EXEC.is_file():
        build, alone = (
            (str(SANDBOX_EXEC), "-p", mac_profile(run, hidden, tools, alone=alone))
            for alone in (False, True)
        )
        box = Box(MACOS, build, alone)
    elif bwrap := shutil.which("bwrap"):
        start = linux_box(bwrap, run, tools)
        box = Box(LINUX, start, start)
    return box if box.name != NONE and _refuses(box, run, secret) else Box(NONE)
