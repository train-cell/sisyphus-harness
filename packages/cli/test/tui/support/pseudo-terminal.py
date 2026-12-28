"""Runs one program in a pseudo terminal, for tests that type and look.

Orders come as lines of JSON on standard input. What the program writes goes to standard output
as it is. A line on standard error says when the program began. The last one says how it has ended,
and whether the terminal is as it was before.
"""

import base64
import contextlib
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios


def set_size(terminal: int, columns: int, rows: int) -> None:
    fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


def main() -> None:
    columns, rows, *command = sys.argv[1:]
    # The first size has to be there before the program looks.
    ready, go = os.pipe()
    child, terminal = pty.fork()
    if child == 0:
        os.read(ready, 1)
        os.close(ready)
        os.close(go)
        os.execvp(command[0], command)
    set_size(terminal, int(columns), int(rows))
    before = termios.tcgetattr(terminal)
    os.write(2, b"begun\n")
    os.write(go, b"x")
    # A long text does not fit in at once, and the program may want to write before it reads on.
    os.set_blocking(terminal, False)
    typed = b""
    waiting: list[bytes] = []
    is_open = True
    orders = b""
    ended = None
    inputs = [terminal, 0]
    while ended is None or (is_open and inputs):
        found, free, _ = select.select(inputs, [terminal] if typed and is_open else [], [], 0.05)
        if terminal in found:
            try:
                piece = os.read(terminal, 65536)
            except BlockingIOError:  # intentionally ignored: there is nothing to read yet
                continue
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                piece = b""
            if piece:
                os.write(1, piece)
            else:
                inputs.remove(terminal)
        elif ended is not None:
            break
        if free:
            # It is full again, and the rest waits for the next round, or the program has ended.
            with contextlib.suppress(OSError):
                typed = typed[os.write(terminal, typed[:1024]) :]
        if 0 in found:
            piece = os.read(0, 65536)
            if not piece:
                # The test has gone, so the terminal closes, and that ends the program.
                inputs = [one for one in inputs if one != 0]
                if is_open:
                    os.close(terminal)
                    is_open = False
                    inputs = []
            orders += piece
            *lines, orders = orders.split(b"\n")
            waiting += lines
        # One after the other: what was typed goes in before the signal that came after it.
        while waiting and not typed:
            order = json.loads(waiting.pop(0))
            if "type" in order and is_open:
                typed = base64.b64decode(order["type"])
            if "resize" in order and is_open:
                set_size(terminal, *order["resize"])
            if "signal" in order and ended is None:
                os.kill(child, getattr(signal, order["signal"]))
            if order.get("hangup") and is_open:
                os.close(terminal)
                is_open = False
                inputs = [0]
        if ended is None:
            done, status = os.waitpid(child, os.WNOHANG)
            if done == child:
                ended = status
    # The lines of the terminal belong to its settings: echo, whole lines, signals.
    is_same = is_open and termios.tcgetattr(terminal)[:4] == before[:4]
    result = {
        "code": os.waitstatus_to_exitcode(ended),
        "isSame": is_same,
        "wasOpen": is_open,
    }
    os.write(2, (json.dumps(result) + "\n").encode())


if __name__ == "__main__":
    main()
