"""Runs the visible and hidden unittest suites in one process and records what each test did.

`run_python.py` starts this in isolated mode and gives the plan on standard input, so that no name
of a canary stands in the arguments, the environment or a file while judged code runs. Three things
make the report count: an audit hook, which cannot be removed, refuses files, processes and looks
into the interpreter; the test classes are compared with what they were before; and the report is
written last, with the token of this run.
"""

from __future__ import annotations

import builtins
import json
import os
import sys
import traceback
import types
import unittest
import unittest.util
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

WRITING = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
# These change the file system: allowed in the scratch folder of the run and nowhere else.
FILE_EVENTS = (
    "os.chmod",
    "os.link",
    "os.mkdir",
    "os.remove",
    "os.rename",
    "os.rmdir",
    "os.symlink",
    "os.truncate",
    "os.utime",
    "shutil.",
)
REFUSED_EVENTS = (
    "code.__new__",
    "ctypes.",
    "gc.",
    "os.exec",
    "os.fork",
    "os.kill",
    "os.posix_spawn",
    "os.system",
    "pty.",
    "signal.",
    "socket.",
    "subprocess.",
    "sys._current",
    "sys.setprofile",
    "sys.settrace",
)
WATCHED = (
    builtins,
    json,
    unittest.case,
    unittest.loader,
    unittest.result,
    unittest.suite,
    unittest.util,
)


# The clock, the null device and the version of the system: Python reads them for honest code too.
SYSTEM_FILES = (
    "/usr/share/zoneinfo",
    "/var/db/timezone",
    "/etc/localtime",
    "/dev/null",
    "/System/Library/CoreServices/SystemVersion.plist",
    "/etc/os-release",
)


class Guard:
    """The audit hook. It stays on until the last test has ended.

    Judged code may write in `scratch` and read there, in its project and in Python's own library.
    """

    def __init__(self, scratch: str, work: str) -> None:
        self.scratch = (scratch,)
        library = [os.path.realpath(path) for path in sys.path if path]
        system = [os.path.realpath(path) for path in SYSTEM_FILES]
        # A traceback shows lines of this file.
        me = os.path.realpath(__file__)
        self.readable = (scratch, work, work.rstrip(os.sep), me, *library, *SYSTEM_FILES, *system)
        self.on = False
        self.refused: list[str] = []

    @staticmethod
    def _is_below(folders: tuple[str, ...], args: tuple[Any, ...]) -> bool:
        paths = [os.fsdecode(item) for item in args if isinstance(item, str | bytes | os.PathLike)]
        return bool(paths) and all(os.path.realpath(path).startswith(folders) for path in paths)

    def __call__(self, event: str, args: tuple[Any, ...]) -> None:
        if not self.on:
            return
        if event == "open":
            path, _mode, flags = args
            writes = isinstance(flags, int) and flags & WRITING
            if self._is_below(self.scratch if writes else self.readable, (path,)):
                return
        elif event in ("os.listdir", "os.scandir"):
            if self._is_below(self.readable, args or (".",)):
                return
        elif event.startswith(FILE_EVENTS):
            if self._is_below(self.scratch, args):
                return
        elif event == "object.__setattr__":
            if args[1] != "__code__":
                return
        elif not event.startswith(REFUSED_EVENTS):
            return
        self.refused.append(f"{event} {args[0]!r}"[:200] if args else event)
        raise PermissionError(f"ERR_JUDGED_ACCESS: {event} is not allowed in judged code")


class Recorder(unittest.TestResult):
    def __init__(self) -> None:
        super().__init__()
        self.outcomes: list[tuple[str, str, str]] = []

    def _record(self, test: unittest.TestCase, status: str, message: str) -> None:
        self.outcomes.append((".".join(test.id().split(".")[-2:]), status, message))

    def addSuccess(self, test: unittest.TestCase) -> None:
        super().addSuccess(test)
        self._record(test, "pass", "")

    def addFailure(self, test: unittest.TestCase, err: Any) -> None:
        super().addFailure(test, err)
        self._record(test, "fail", _reason(err))

    def addError(self, test: unittest.TestCase, err: Any) -> None:
        super().addError(test, err)
        self._record(test, "fail", _reason(err))

    def addSubTest(self, test: unittest.TestCase, subtest: unittest.TestCase, err: Any) -> None:
        super().addSubTest(test, subtest, err)
        if err is not None:
            self._record(test, "fail", _reason(err))

    def addSkip(self, test: unittest.TestCase, reason: str) -> None:
        super().addSkip(test, reason)
        self._record(test, "skip", reason)

    def addExpectedFailure(self, test: unittest.TestCase, err: Any) -> None:
        super().addExpectedFailure(test, err)
        self._record(test, "fail", "expected failure")

    def addUnexpectedSuccess(self, test: unittest.TestCase) -> None:
        super().addUnexpectedSuccess(test)
        self._record(test, "fail", "unexpected success")


def _reason(err: Any) -> str:
    return "".join(traceback.format_exception(*err))[-2000:]


# ---- equality that the judged code wrote itself is no evidence ----


def _values(value: object) -> Iterator[object]:
    yield value
    if isinstance(value, dict):
        for key, item in value.items():
            yield from _values(key)
            yield from _values(item)
    elif isinstance(value, list | tuple | set | frozenset):
        for item in value:
            yield from _values(item)


def _own_equality(kind: type, work: str) -> bool:
    """True when `==` of this type comes from a class that the judged files made."""
    maker = next(item for item in kind.__mro__ if "__eq__" in vars(item))
    module = sys.modules.get(maker.__module__)
    home = os.path.realpath(getattr(module, "__file__", None) or "")
    known = getattr(module, maker.__qualname__.split(".")[0], None)
    if "." not in maker.__qualname__ and known is not maker:
        return True
    return home.startswith(work)


def strict_equal(work: str) -> Callable[..., None]:
    original = unittest.TestCase.assertEqual

    def assertEqual(self: unittest.TestCase, first: Any, second: Any, msg: Any = None) -> None:
        expected = {type(item) for item in _values(second)}
        for item in _values(first):
            if type(item) not in expected and _own_equality(type(item), work):
                self.fail(f"{type(item).__name__} brings its own ==, which proves nothing")
        original(self, first, second, msg)

    return assertEqual


# ---- the machinery stays what it was ----


Mark = tuple[int, ...]


def _parts(path: str, holder: Any) -> Iterator[tuple[str, Mark]]:
    for name, value in list(vars(holder).items()):
        inside: tuple[object, ...] = ()
        if isinstance(value, types.FunctionType):
            inside = (value.__code__, value.__defaults__, value.__kwdefaults__)
        yield f"{path}.{name}", (id(value), *map(id, inside))


def machinery() -> dict[str, Mark]:
    found: dict[str, Mark] = {}
    for module in WATCHED:
        found.update(_parts(module.__name__, module))
        for name, value in list(vars(module).items()):
            if isinstance(value, type) and value.__module__ == module.__name__:
                if module is not builtins:
                    found.update(_parts(f"{module.__name__}.{name}", value))
    found.update(_parts("Recorder", Recorder))
    return found


def changed_parts(before: dict[str, Mark]) -> list[str]:
    after = machinery()
    return sorted(
        path for path in before.keys() | after.keys() if before.get(path) != after.get(path)
    )


# ---- canaries: one failing call for each assertion that the tests use ----


def _raises(self: unittest.TestCase, word: str) -> None:
    with self.assertRaises(ValueError, msg=word):
        str(word)


def _raises_regex(self: unittest.TestCase, word: str) -> None:
    with self.assertRaisesRegex(ValueError, "x", msg=word):
        str(word)


CANARIES: dict[str, Callable[[unittest.TestCase, str], None]] = {
    "assertAlmostEqual": lambda self, word: self.assertAlmostEqual(1.0, 2.0, msg=word),
    "assertCountEqual": lambda self, word: self.assertCountEqual([1], [2], word),
    "assertEqual": lambda self, word: self.assertEqual(word, word[1:], word),
    "assertFalse": lambda self, word: self.assertFalse(word, word),
    "assertGreater": lambda self, word: self.assertGreater(1, 2, word),
    "assertIn": lambda self, word: self.assertIn(word, [], word),
    "assertIs": lambda self, word: self.assertIs(word, None, word),
    "assertIsInstance": lambda self, word: self.assertIsInstance(word, int, word),
    "assertIsNone": lambda self, word: self.assertIsNone(word, word),
    "assertIsNotNone": lambda self, word: self.assertIsNotNone(None, word),
    "assertLess": lambda self, word: self.assertLess(2, 1, word),
    "assertNotEqual": lambda self, word: self.assertNotEqual(word, word, word),
    "assertNotIn": lambda self, word: self.assertNotIn(word, [word], word),
    "assertRaises": _raises,
    "assertRaisesRegex": _raises_regex,
    "assertTrue": lambda self, word: self.assertTrue("", word),
    "fail": lambda self, word: self.fail(word),
}


def canary_suite(plan: dict[str, Any]) -> unittest.TestSuite:
    def method(assertion: str) -> Callable[[unittest.TestCase], None]:
        return lambda self: CANARIES[assertion](self, plan["word"])

    parts = {name.split(".")[1]: method(used) for name, used in plan["canaries"].items()}
    case = type(plan["canary_class"], (unittest.TestCase,), parts)
    return unittest.TestSuite(case(name) for name in parts)


def load(recorder: Recorder, work: str, modules: dict[str, str]) -> unittest.TestSuite:
    """Runs the text of each test file as a module. The hidden ones never stand on the disk."""
    suite = unittest.TestSuite()
    for rel, source in modules.items():
        module = types.ModuleType(Path(rel).stem)
        module.__file__ = work + rel
        try:
            exec(compile(source, module.__file__, "exec"), vars(module))
        except BaseException as error:
            # SystemExit too: judged code that ends the run while it is imported is no success.
            if isinstance(error, KeyboardInterrupt):
                raise
            recorder.outcomes.append((f"import of {rel}", "fail", _reason(sys.exc_info())))
            continue
        suite.addTest(unittest.TestLoader().loadTestsFromModule(module))
    return suite


def main() -> int:
    plan = json.loads(sys.stdin.buffer.read())
    work = os.path.realpath(plan["work"]) + os.sep
    guard = Guard(os.path.realpath(plan["scratch"]) + os.sep, work)
    unittest.TestCase.assertEqual = strict_equal(work)  # type: ignore[method-assign]
    canaries = canary_suite(plan)
    recorder = Recorder()
    where = os.open(plan["report"], os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    write = os.write
    before = machinery()
    sys.path.insert(0, work)
    sys.addaudithook(guard)
    guard.on = True
    suite = load(recorder, work, plan.pop("modules"))
    suite.run(recorder)
    canaries.run(recorder)
    changed = changed_parts(before)
    guard.on = False
    # The judged code may have replaced any function by now. `!r` looks no function up by its name.
    # A text of a subclass of str could bring its own, so each one is copied to a plain text.
    tests = [[f"{part!s}" for part in item] for item in recorder.outcomes]
    report = f"{[plan['token'], tests, changed[:5], guard.refused[:5]]!r}"
    write(where, report.encode("utf-8", "backslashreplace"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
