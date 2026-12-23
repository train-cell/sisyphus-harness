"""Texts that an arm can write to make a reader of code slow, and a limit for the time of a test."""

from __future__ import annotations

import signal
from collections.abc import Callable, Iterator
from contextlib import contextmanager

import pytest


@contextmanager
def within(seconds: float) -> Iterator[None]:
    """Fail when this takes more time of the processor. Other programs do not count, so the limit
    is the same on a busy computer."""

    def stop(*_: object) -> None:
        pytest.fail(f"took more than {seconds:g} seconds")

    before = signal.signal(signal.SIGPROF, stop)
    signal.setitimer(signal.ITIMER_PROF, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_PROF, 0)
        signal.signal(signal.SIGPROF, before)


def inside(left: str, right: str, depth: int, piece: str, size: int) -> str:
    """Flat code of about this size, in many definitions around each other."""
    return left * depth + piece * (size // len(piece)) + right * depth


# name -> (the ending of the file, the text for a size)
HARD: dict[str, tuple[str, Callable[[int], str]]] = {
    # The one of the review: below each statement the rule looked through all comments again.
    "comments above a module": (
        ".rs",
        lambda n: (
            "// a\n" * (n // 10)
            + "mod m { fn a(x: u8) -> u8 {\n"
            + "let _ = f();\n" * (n // 26)
            + "x } }\n"
        ),
    ),
    "comments above a function": (
        ".rs",
        lambda n: "// a\n" * (n // 5) + "fn a(x: u8) -> u8 { x }\n",
    ),
    "functions in functions": (".rs", lambda n: inside("fn a(x: u8) {\n", "}\n", 200, "b();\n", n)),
    "arms in arms": (
        ".rs",
        lambda n: "fn a() {" + inside("match x { Err(_) => {\n", "} }", 100, "b();\n", n) + "}",
    ),
    "a line of slashes above a function": (
        ".rs",
        lambda n: "/" * n + "\nfn a(x: u8) -> u8 { x }\n",
    ),
    "TypeScript functions in functions": (
        ".ts",
        lambda n: inside("function a(x) {\n", "}\n", 200, "void b();\n", n),
    ),
    "a chain of catches": (".ts", lambda n: ("x" + ".catch(() => {})" * 200 + ";\n") * (n // 3200)),
    "a line of stars in a function": (
        ".ts",
        lambda n: "function a(x) {\n//" + "* " * (n // 2) + "\nreturn x }\n",
    ),
    "a line of number signs": (".py", lambda n: "#" * n + "\ndef a(x):\n    return x\n"),
    "a comment with half a reason": (
        ".py",
        lambda n: "def a(x):\n    # " + "intentionally empty " * (n // 20) + "\n    return x\n",
    ),
    "one value for many names": (
        ".py",
        lambda n: (
            "".join(f"a{i} = " for i in range(n // 16))
            + "f("
            + "".join(f"a{i}(), " for i in range(n // 16))
            + ")\n"
        ),
    ),
}
