"""Shared test setup: a fixed clock zone, a home where nobody can make a file, a name of its own for
each of many test files, a machine-readable list of results and the egress guard.

The guard (plan §13) stops every connection and name lookup of this process that would leave the
machine. It fails the test that tried it, also when the test hid the error. Loopback addresses and
Unix sockets work. It is an audit hook: Python itself calls it in every function of `socket`, no
matter how that function was imported. It does not see other processes, also not those that a test
starts, and it does not see native libraries that open their own sockets.
"""

import faulthandler
import ipaddress
import json
import os
import signal
import socket
import sys
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

os.environ["TZ"] = "UTC"
os.environ["APP_GATEWAY_MODE"] = "mock"
# As in `vitest.config.cts`: a program that a test starts without a word about its home would work
# in that of the person. In this one nobody can make a file.
os.environ["APP_HOME"] = "/dev/null/this-test-has-named-no-home"
time.tzset()
if signal.getsignal(signal.SIGINT) is signal.SIG_IGN:
    # A shell script that starts a command with `&` makes it ignore Ctrl-C, and every program below
    # takes that over. Tests send this signal and mean the one of a person at a terminal.
    signal.signal(signal.SIGINT, signal.default_int_handler)
_results: dict[str, str] = {}
_attempts: list[str] = []
_outside_tests: list[str] = []
_target = os.environ.get("HARNESS_PYTEST_RESULTS")
_limit_s = os.environ.get("HARNESS_PYTEST_LIMIT_S")
if _target and _limit_s:
    # A program that takes longer hangs. It writes down where each of its threads is, and ends.
    _hang = Path(_target).with_suffix(".hang").open("w", encoding="utf-8")
    faulthandler.dump_traceback_later(float(_limit_s), exit=True, file=_hang)


class EgressBlockedError(ConnectionError):
    """An outgoing connection that the guard stopped."""


def _is_address(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


def _is_loopback(host: str) -> bool:
    if not _is_address(host):
        return host.lower() == "localhost"
    address = ipaddress.ip_address(host)
    mapped = address.ipv4_mapped if isinstance(address, ipaddress.IPv6Address) else None
    return (mapped or address).is_loopback


def _text(value: object) -> str:
    return value.decode("ascii", "replace") if isinstance(value, bytes) else str(value)


def _outside_target(event: str, args: tuple[object, ...]) -> str | None:
    """Where a socket call would go when it leaves this machine, else None."""
    if event in {"socket.connect", "socket.sendto", "socket.sendmsg"}:
        sock, address = args[0], args[1]
        # A connected socket sends without an address. Its target was checked when it was connected.
        if address is None or getattr(sock, "family", None) == socket.AF_UNIX:
            return None
        if not isinstance(address, tuple):
            return _text(address)
        return None if _is_loopback(_text(address[0])) else f"{_text(address[0])}:{address[1]}"
    if event in {"socket.getaddrinfo", "socket.gethostbyname"}:
        # No name, or an address, needs no name server.
        if args[0] is None or not args[0]:
            return None
        host = _text(args[0])
        return None if _is_loopback(host) or _is_address(host) else host
    if event in {"socket.gethostbyaddr", "socket.getnameinfo"}:
        host = _text(args[0][0] if isinstance(args[0], tuple) else args[0])
        return None if _is_loopback(host) else host
    return None


def _guard(event: str, args: tuple[object, ...]) -> None:
    if not event.startswith("socket."):
        return
    target = _outside_target(event, args)
    if target is not None:
        _attempts.append(f"{event} {target}")
        raise EgressBlockedError(f"ERR_EGRESS_BLOCKED: {event} to {target} was stopped")


sys.addaudithook(_guard)


def _recorded(found: list[str]) -> str:
    return f"ERR_EGRESS_RECORDED: {len(found)} outgoing connection(s) were stopped: {found[:5]}"


def pytest_configure(config: pytest.Config) -> None:
    """Some test files in different folders have the same name, and pytest refuses the second one.
    When it is asked for more than one file, each is read under a name made of its folders. One file
    alone is read as ever, and so are the tests below `packaging`, which import each other by their
    short names."""
    begin = config.invocation_params.dir
    named = {(begin / one.partition("::")[0]).resolve() for one in config.args}
    own = [(config.rootpath / place).resolve() for place in config.getini("testpaths")]
    is_many = len(named) > 1 or any(one.is_dir() for one in named)
    if is_many and all(any(one.is_relative_to(place) for place in own) for one in named):
        config.option.importmode = "importlib"


@pytest.fixture(autouse=True)
def _no_egress() -> Iterator[None]:
    """Set up before the other fixtures of a test and torn down after them."""
    _outside_tests.extend(_attempts)
    _attempts.clear()
    yield
    found = list(_attempts)
    _attempts.clear()
    if found:
        pytest.fail(_recorded(found), pytrace=False)


@pytest.hookimpl(trylast=True)
def pytest_collection_finish(session: pytest.Session) -> None:
    """Every chosen test is in the results from here on, also one that is never started."""
    _results.update(dict.fromkeys((item.nodeid for item in session.items), "not started"))


def pytest_runtest_logreport(report: pytest.TestReport) -> None:
    if report.when == "call" or report.outcome != "passed":
        previous = _results.get(report.nodeid)
        if previous != "failed":
            _results[report.nodeid] = report.outcome


@pytest.hookimpl(trylast=True)
def pytest_sessionfinish(session: pytest.Session) -> None:
    if _target:
        Path(_target).write_text(json.dumps(_results, ensure_ascii=False), encoding="utf-8")
    # Attempts while files were imported, or in the clean-up of a module: no single test owns them.
    left = [*_outside_tests, *_attempts]
    if left:
        # Not the number of a failed test, because a file with that one may run once more (D53).
        session.exitstatus = pytest.ExitCode.INTERNAL_ERROR
        session.config.get_terminal_writer().line(f"\n{_recorded(left)}", red=True)
