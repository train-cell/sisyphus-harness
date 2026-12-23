"""What stands before every program of somebody else, so that a voice does not leave this machine.
The program can use everything here except the network. When the system has no such wall, no program
starts."""

from __future__ import annotations

import shutil
import sys
from pathlib import Path
from typing import Final

from harness_voice.errors import VoiceFailure

SANDBOX_EXEC: Path = Path("/usr/bin/sandbox-exec")
_PROFILE: Final = "(version 1)(allow default)(deny network*)"
BWRAP_IN = "/usr/bin:/bin:/usr/local/bin"


def wall() -> tuple[str, ...]:
    """The words before a command. Empty when there is no wall."""
    if sys.platform == "darwin":
        return (str(SANDBOX_EXEC), "-p", _PROFILE) if SANDBOX_EXEC.is_file() else ()
    bwrap = shutil.which("bwrap", path=BWRAP_IN)
    if bwrap is None:
        return ()
    return (bwrap, "--dev-bind", "/", "/", "--unshare-net", "--die-with-parent", "--")


def name() -> str:
    return Path(found[0]).name if (found := wall()) else ""


def needed() -> tuple[str, ...]:
    found = wall()
    if not found:
        raise VoiceFailure("ERR_VOICE_OPEN", "sandbox-exec or bwrap is needed")
    return found
