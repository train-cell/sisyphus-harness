"""How a program runs that lets others work for a long time in the arena: it can be stopped with
them, and they cannot read what it was told."""

from __future__ import annotations

import json
import os
import signal
import sys
import threading
import time
from collections.abc import Callable, Sequence
from types import FrameType
from typing import Final, NoReturn

FROM_PIPE: Final = "--arguments-from-pipe"
# Said by a program that holds the other end of the standard input. When that end closes, that
# program is gone, also after a SIGKILL, when it could tell nobody.
TIED: Final = "--stop-when-stdin-closes"
# Less than any pipe holds, so the write below cannot block.
MAX_HIDDEN: Final = 8000
# So long a tied program may take to end once the other one is gone. It gives five seconds to what
# it has started itself.
LAST_S = 30.0


def begin(module: str, commands: Sequence[str], main: Callable[[list[str]], int]) -> NoReturn:
    """`module` is started with `python -m`, and `commands` are the ones that let others work."""
    for number in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, _stop)
    given = _arguments(module, commands)
    if TIED in given:
        given = [word for word in given if word != TIED]
        threading.Thread(target=_stop_with_the_other_end, daemon=True).start()
    raise SystemExit(main(given))


def _stop_with_the_other_end() -> None:
    while os.read(0, 4096):
        pass
    os.kill(os.getpid(), signal.SIGTERM)
    # This thread ends with the program. When it is still here after that time, the program does not
    # listen, and whoever would have killed it is gone.
    time.sleep(LAST_S)
    os.kill(os.getpid(), signal.SIGKILL)


def _stop(number: int, frame: FrameType | None) -> NoReturn:
    raise KeyboardInterrupt


def _arguments(module: str, commands: Sequence[str]) -> list[str]:
    """The arguments of this program, taken out of the list of processes.

    Whoever works in the arena can read that list, and the arguments say where the examples with
    their answers are. So the program starts itself again and gets them through a pipe, like the
    arena does it.
    """
    given = sys.argv[1:]
    if given[:1] == [FROM_PIPE]:
        with os.fdopen(int(given[1]), "r", encoding="utf-8") as pipe:
            hidden: list[str] = json.load(pipe)
        return hidden
    raw = json.dumps(given).encode()
    if not set(commands).intersection(given) or len(raw) > MAX_HIDDEN:
        return given
    reader, writer = os.pipe()
    os.write(writer, raw)
    os.close(writer)
    os.set_inheritable(reader, True)
    os.execv(sys.executable, [sys.executable, "-m", module, FROM_PIPE, str(reader)])
