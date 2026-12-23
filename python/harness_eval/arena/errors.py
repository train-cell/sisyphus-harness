"""The error types of the arena, and what lies with the machine."""

from __future__ import annotations

import errno

from harness_eval.graders.workspace import OF_THE_MACHINE

NO_PROCESS_TABLE = "ERR_PROCESS_TABLE"


class ArenaError(Exception):
    """A refused input or step. The code is stable; the message names the problem, not a secret."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


class NotStartedError(ArenaError):
    """The program never started, and that was not its own fault."""

    def __init__(self, message: str) -> None:
        super().__init__("ERR_NOT_STARTED", message)


def of_the_machine(error: BaseException) -> bool:
    """Whether the machine gave up, whatever the arm did: no memory, no room, no process left."""
    if isinstance(error, OSError):
        return error.errno in OF_THE_MACHINE or error.errno == errno.EAGAIN
    if isinstance(error, ArenaError) and error.code == NO_PROCESS_TABLE:
        return True
    return isinstance(error, MemoryError)


def told(error: BaseException) -> str:
    """An error as the text of an incident, with a stable code in front."""
    if isinstance(error, ArenaError):
        return str(error)
    return f"ERR_ATTEMPT: {type(error).__name__}: {error}"
