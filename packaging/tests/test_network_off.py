"""What may use the network after an install (plan section 16.3, H14 P7, card M8.1).

The installed program has one list of everything that can (`NETWORK_ROWS` in
packages/cli/src/work/network.ts, from which the privacy page is drawn), and its server says of each
one whether it is on now. This asks the server of a home that nobody has touched."""

from __future__ import annotations

import http.cookiejar
import json
import subprocess
import urllib.request
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from installed import Computer

from conftest import short_home

# The page that this test reads the list from. Whoever reads it has it open.
THE_PAGE_ITSELF = "studio_page"


@contextmanager
def studio(computer: Computer, home: Path) -> Iterator[Studio]:
    server = subprocess.Popen(
        computer.command(
            "web", "--port", "0", "--json", "--print-code", "--stop-when-stdin-closes"
        ),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env={**computer.environment, "APP_HOME": str(home)},
        cwd=computer.life.person,
    )
    try:
        assert server.stdout is not None and server.stderr is not None
        line = server.stdout.readline()
        assert line, server.stderr.read()
        said = json.loads(line)
        yield Studio(said["url"].rstrip("/"), said["code"])
    finally:
        server.communicate(timeout=60)


class Studio:
    """A signed in reader of the page."""

    def __init__(self, address: str, code: str) -> None:
        self.address = address
        cookies = urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
        self._opener = urllib.request.build_opener(cookies)
        self._token = ""
        self._token = self.asks("auth/session", {"code": code})["csrf_token"]

    def asks(self, path: str, body: dict[str, object] | None = None) -> Any:
        data = None if body is None else json.dumps(body).encode()
        headers = {"origin": self.address, "content-type": "application/json"}
        if self._token:
            headers["x-csrf-token"] = self._token
        request = urllib.request.Request(f"{self.address}/api/v1/{path}", data, headers)
        with self._opener.open(request, timeout=30) as answer:
            return json.loads(answer.read())["data"]


def on_now(rows: list[dict[str, Any]]) -> list[str]:
    return [row["id"] for row in rows if row["on_now"] is True]


def test_no_network_feature_is_on_after_an_install(computer: Computer) -> None:
    home = short_home() / "home"
    with studio(computer, home) as page:
        rows = page.asks("network")["rows"]
    named = {row["id"] for row in rows}
    assert {"model_provider", "whatsapp", "radar_feeds", "browser", "other_computers"} <= named
    assert on_now(rows) == [THE_PAGE_ITSELF]
    # A row without a "now" waits for a person each time, or is for tests alone.
    assert {row["default"] for row in rows if row["on_now"] is None} <= {"when_asked", "tests_only"}
    assert [path.name for path in (home / "config").rglob("*") if path.is_file()] == []


def test_a_feature_that_somebody_switches_on_is_seen(computer: Computer) -> None:
    """The test above would be worth nothing if the list always said no."""
    home = short_home() / "home"
    env = {**computer.environment, "APP_HOME": str(home)}
    address = ("--address", "https://models.example/v1", "--price", "1,1,1")
    for words in (
        ("models", "add", "far", "a-model", *address),
        ("flags", "set", "gateway.api", "on"),
    ):
        done = computer.run(*words, env=env)
        assert done.returncode == 0, (words, done.stdout, done.stderr)
    with studio(computer, home) as page:
        assert set(on_now(page.asks("network")["rows"])) == {
            THE_PAGE_ITSELF,
            "model_provider",
            "local_api",
        }
