"""A model server of a person, played (plan §11.6): it stands on this computer, speaks the form of
OpenAI, counts what it is asked, and says after each answer what that has used.

stands in: a real model, which would cost money or would have to be downloaded. The program, its
kernel and the Arena ask it as they ask every server that a person has set up."""

from __future__ import annotations

import json
import os
import pty
import re
import select
import subprocess
import threading
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from tests.harness_experiments.lab import says

Turn = dict[str, Any]
# Counts of one answer: read, of it from the cache, written.
USED = (900, 300, 50)


@dataclass
class Played:
    """`answer` gets the words of a request and gives a turn, or a number for a refusal."""

    answer: Callable[[str], Turn | int]
    url: str = ""
    asked: list[str] = field(default_factory=list)
    counts: bool = True

    @property
    def calls(self) -> int:
        return len(self.asked)


class _Handler(BaseHTTPRequestHandler):
    played: Played

    def log_message(self, format: str, *args: Any) -> None:
        """Nobody reads it."""

    def do_GET(self) -> None:
        models = [{"id": name, "object": "model"} for name in ("one", "large", "small")]
        self._send(200, "application/json", json.dumps({"object": "list", "data": models}))

    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers["content-length"]))
        if not self.path.endswith("/chat/completions"):
            self._send(404, "application/json", "{}")
            return
        request = json.loads(body)
        words = json.dumps(request["messages"], ensure_ascii=False)
        self.played.asked.append(request["model"])
        turn = self.played.answer(words)
        if isinstance(turn, int):
            self._send(turn, "application/json", json.dumps({"error": {"message": "no"}}))
            return
        lines = [f"data: {json.dumps(piece)}\n\n" for piece in self._pieces(request, turn)]
        self._send(200, "text/event-stream", "".join([*lines, "data: [DONE]\n\n"]))

    def _pieces(self, request: Mapping[str, Any], turn: Turn) -> Iterator[dict[str, Any]]:
        head = {"id": "a", "object": "chat.completion.chunk", "created": 1}
        head["model"] = request["model"]

        def piece(delta: dict[str, Any], finish: str | None = None) -> dict[str, Any]:
            return {**head, "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}

        yield piece({"role": "assistant"})
        for chunk in turn["chunks"]:
            if chunk["type"] == "text":
                yield piece({"content": chunk["text"]})
            elif chunk["type"] == "tool_call":
                function = {"name": chunk["name"], "arguments": ""}
                call = {"index": 0, "id": chunk["id"], "type": "function", "function": function}
                yield piece({"tool_calls": [call]})
            else:
                function = {"arguments": chunk["text"]}
                yield piece({"tool_calls": [{"index": 0, "function": function}]})
        yield piece({}, "tool_calls" if turn["finish"] == "tool_use" else "stop")
        if self.played.counts:
            read, cached, written = USED
            usage = {
                "prompt_tokens": read,
                "completion_tokens": written,
                "total_tokens": read + written,
                "prompt_tokens_details": {"cached_tokens": cached},
            }
            yield {**head, "choices": [], "usage": usage}

    def _send(self, status: int, kind: str, text: str) -> None:
        body = text.encode()
        self.send_response(status)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


@contextmanager
def a_server(answer: Callable[[str], Turn | int], *, counts: bool = True) -> Iterator[Played]:
    played = Played(answer, counts=counts)
    handler = type("Handler", (_Handler,), {"played": played})
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    played.url = f"http://127.0.0.1:{server.server_address[1]}/v1"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield played
    finally:
        server.shutdown()
        server.server_close()


def gives_up(_words: str) -> Turn:
    """It says at once that it does not know. The attempt comes to its end, and it is wrong."""
    return says('I do not know.\n{"status": "not_possible", "value": null}')


def a_home(root: Path, url: str, *models: Mapping[str, Any], **limits: Any) -> Path:
    """The home of a person who has set up a server of this computer."""
    home = root / "home of the person"
    config = home / "config"
    config.mkdir(parents=True)
    own = [{"context_window": 64_000, "max_output_tokens": 2_000, **model} for model in models]
    provider = {"id": "here", "dialect": "openai", "base_url": url, "models": own}
    file = {"default": f"here/{models[0]['id']}", "providers": [provider]}
    (config / "models.json").write_text(json.dumps(file), encoding="utf-8")
    if limits:
        (config / "limits.json").write_text(json.dumps(limits), encoding="utf-8")
    return home


def env_of(home: Path) -> dict[str, str]:
    """A person at a terminal. In the checks of the project the word CI may stand in it."""
    return {**{k: v for k, v in os.environ.items() if k != "CI"}, "APP_HOME": str(home)}


@dataclass(frozen=True)
class Said:
    code: int
    out: str
    told: str

    def json(self) -> dict[str, Any]:
        value: dict[str, Any] = json.loads(self.out)
        return value


QUESTION = "Type yes and Return to begin"


def at_a_terminal(
    command: Sequence[str], env: Mapping[str, str], says: str, patience_s: float = 600
) -> Said:
    """Runs a command at a terminal, and types `says` when it asks. Only its result goes into a
    pipe, as when a person keeps it in a file."""
    leader, follower = pty.openpty()
    try:
        program = subprocess.Popen(
            command, env=env, stdin=follower, stdout=subprocess.PIPE, stderr=follower
        )
        assert program.stdout is not None
        out, said, told = program.stdout.fileno(), b"", b""
        is_asked, until, is_open = False, time.monotonic() + patience_s, True
        while is_open or select.select([leader], [], [], 0)[0]:
            assert time.monotonic() < until, told.decode()
            for one in select.select([leader, *([out] if is_open else [])], [], [], 1.0)[0]:
                piece = os.read(one, 65_536)
                if one == leader:
                    told += piece
                else:
                    said, is_open = said + piece, bool(piece)
            if not is_asked and QUESTION in told.decode(errors="replace"):
                is_asked = True
                os.write(leader, says.encode() + b"\n")
        return Said(program.wait(), said.decode(), told.decode().replace("\r\n", "\n"))
    finally:
        os.close(leader)
        os.close(follower)


def number_in(text: str, unit: str) -> int:
    """The number that stands before a word, such as `1,200 calls`."""
    found = re.search(rf"([\d,]+) {unit}", text)
    assert found is not None, text
    return int(found.group(1).replace(",", ""))
