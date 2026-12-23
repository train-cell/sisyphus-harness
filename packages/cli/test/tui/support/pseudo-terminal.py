"""Runs one program in a pseudo terminal, for tests that type and look.

Orders come as lines of JSON on standard input. What the program writes goes to standard output as it is. When the program has ended,
the last line on standard error says how, and whether the terminal is as it was before. A line before it says when the program began.
"""

import base64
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
    is_open = True
    orders = b""
    ended = None
    inputs = [terminal, 0]
    while ended is None or (is_open and inputs):
        found, _, _ = select.select(inputs, [], [], 0.05)
        if terminal in found:
            try:
                piece = os.read(terminal, 65536)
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
            for line in lines:
                order = json.loads(line)
                if "type" in order and is_open:
                    os.write(terminal, base64.b64decode(order["type"]))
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
