"""The wall around a block that runs, on a Mac.

Anybody may propose a change of a guide, and the runner does what stands in it. So a block writes
only into its temporary home and into the folders in which a kernel keeps a command, reads nothing
in the home of the person but the checkout and the tools that it needs, reaches no other computer,
and asks the keychain nothing. What lies outside of the home of the person it can read.

The rules for the network are those of scripts/no-network.sh, read from there, and they come with
its exceptions: `ps`, `top`, `sandbox-exec` and the helper of `sshd` start outside of this wall,
because the kernel builds walls of its own with the third one. The Chromium of the tests stays
inside: no block needs it, so the rules are given a folder that has none. So this holds a mistake
and a careless change, and it is no prison for somebody who wants out: a change of a guide is read
like a change of a test. Elsewhere than on a Mac there is no wall.
"""

from __future__ import annotations

import json
import os
import pwd
import re
import shutil
import subprocess
import sys
from collections.abc import Iterable
from functools import cache
from pathlib import Path

from doc_check.brand import REPO

NETWORK = REPO / "scripts" / "no-network.sh"
KEYCHAIN = ("com.apple.SecurityServer", "com.apple.securityd.xpc")
TOOLS = ("node", "git", "uv", "bash")
# The kernel of the demo is told no folder for temporary files. So it makes the private folder of a
# command where the system has them (crates/harness-trust/src/sandbox/folder.rs), as every other
# kernel of this person does.
BOXES = r"^/private/var/folders/[^/]+/[^/]+/T/harness-box-"


@cache
def network_rules() -> str:
    found = re.search(r"^profile='(\(version 1\).*?)'$", NETWORK.read_text("utf-8"), re.S | re.M)
    if found is None:
        raise ValueError(f"{NETWORK} has no profile that can be read")
    return found[1]


@cache
def person() -> Path:
    """The home of whoever runs this, also when the environment names another one."""
    return Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()


def folder_of(tool: Path) -> Path:
    """The folder that a tool needs. What lies in ~/.local belongs to many programs, so of such a
    folder only the one with the tool itself is opened."""
    above = tool.parent.parent
    return above if person() in above.parent.parents else tool.parent


@cache
def needed() -> tuple[Path, ...]:
    """What a block has to read, when it lies in the home of the person: the checkout with the one
    that it shares its caches with, and the folders of the tools. Never the whole home."""
    ask = ["git", "-C", str(REPO), "rev-parse", "--path-format=absolute", "--git-common-dir"]
    shared = subprocess.run(ask, capture_output=True, text=True, check=False).stdout.strip()
    tools = [folder_of(Path(at).resolve()) for name in TOOLS if (at := shutil.which(name))]
    folders = [REPO, Path(sys.base_prefix), *tools]
    if shared:
        folders.append(Path(shared).parent)
    return tuple(found for one in folders if person() in (found := one.resolve()).parents)


def _paths(paths: Iterable[Path]) -> str:
    return " ".join(f"(subpath {json.dumps(str(path), ensure_ascii=False)})" for path in paths)


def walled(argv: list[str], home: Path, writes: Iterable[Path] = ()) -> list[str]:
    """`argv` behind the wall. It may write into its home and into `writes`."""
    if sys.platform != "darwin":
        return argv
    names = " ".join(f'(global-name "{name}")' for name in KEYCHAIN)
    own = _paths([home.resolve(), *(path.resolve() for path in writes)])
    # The last rule that fits counts.
    rules = [
        network_rules(),
        f"(deny mach-lookup {names})",
        "(deny file-write*)",
        f"(deny file-read-data {_paths([person()])})",
        f"(allow file-read-data {_paths(needed())})",
        f'(allow file-write* (subpath "/dev") (regex #"{BOXES}") {own})',
        f"(allow file-read-data {own})",
    ]
    return ["/usr/bin/sandbox-exec", "-D", "BROWSERS=/var/empty", "-p", "\n".join(rules), *argv]
