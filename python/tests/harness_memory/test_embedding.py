"""The adapter for a local embedding server: only this machine, only the model that was named, and
every bad answer is an error of the server and not of the search. The server here is a stand-in with
fixed answers."""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

import pytest
from harness_memory.errors import MemoryFailure
from harness_memory.search import LocalEmbedder


class _Server(HTTPServer):
    answer: Any = None
    status = 200
    seen: list[tuple[str, dict[str, str], Any]]


class _Handler(BaseHTTPRequestHandler):
    server: _Server

    def do_GET(self) -> None:
        self._send({"data": [{"id": "small"}, {"id": "other"}]})

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.seen.append((self.path, dict(self.headers), body))
        answer = self.server.answer
        if answer is None:
            entries = [
                {"index": place, "embedding": [float(len(text)), 1.0]}
                for place, text in enumerate(body["input"])
            ]
            answer = {"data": entries[::-1]}
        self._send(answer)

    def _send(self, answer: Any) -> None:
        data = answer if isinstance(answer, bytes) else json.dumps(answer).encode()
        self.send_response(self.server.status)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Location", "http://127.0.0.1:1/elsewhere")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format: str, *args: Any) -> None:
        pass


@pytest.fixture
def server() -> Iterator[_Server]:
    made = _Server(("127.0.0.1", 0), _Handler)
    made.seen = []
    thread = threading.Thread(target=made.serve_forever, kwargs={"poll_interval": 0.02})
    thread.start()
    try:
        yield made
    finally:
        made.shutdown()
        thread.join()
        made.server_close()


def _embedder(server: _Server, model: str = "small") -> LocalEmbedder:
    return LocalEmbedder(f"http://127.0.0.1:{server.server_address[1]}", model)


def test_every_text_gets_its_own_vector_whatever_the_order_of_the_answer(server: _Server) -> None:
    model = _embedder(server)
    assert model.ready()
    texts = ["α" * length for length in range(1, 41)]
    vectors = model.embed(texts)
    assert len(vectors) == 40
    assert [round(vector[0] / vector[1]) for vector in vectors] == list(range(1, 41))
    assert [len(body["input"]) for _, _, body in server.seen] == [16, 16, 8]
    path, headers, body = server.seen[0]
    assert path == "/v1/embeddings" and body["model"] == "small"
    assert "Authorization" not in headers and "Cookie" not in headers


def test_a_model_that_the_server_does_not_have_is_not_ready(server: _Server) -> None:
    assert not _embedder(server, "large").ready()
    server.status = 503
    assert not _embedder(server).ready()


@pytest.mark.parametrize(
    "answer",
    [
        b"<html>",
        b"[" * 100_000,
        {},
        [],
        {"data": []},
        {"data": [{"embedding": [1.0]}, {"embedding": [1.0]}]},
        {"data": [{"index": 1, "embedding": [1.0]}]},
        {"data": [{"index": 0, "embedding": "x"}]},
        {"data": [{"index": 0, "embedding": [0, 0]}]},
        {"data": [{"index": 0, "embedding": [None]}]},
        {"data": ["x"]},
        b'{"data": [{"index": 0, "embedding": [1e999]}]}',
    ],
)
def test_a_bad_answer_is_an_error_of_the_server(server: _Server, answer: Any) -> None:
    server.answer = answer
    with pytest.raises(MemoryFailure) as failure:
        _embedder(server).embed(["κείμενο"])
    assert failure.value.code == "ERR_EMBEDDER"
    assert "κείμενο" not in str(failure.value)


@pytest.mark.parametrize("status", [301, 307, 401, 500])
def test_a_redirect_is_not_followed_and_an_error_is_one(server: _Server, status: int) -> None:
    server.status = status
    with pytest.raises(MemoryFailure, match=str(status)):
        _embedder(server).embed(["x"])
    assert len(server.seen) == 1


def test_nobody_there_is_not_ready(server: _Server) -> None:
    port = server.server_address[1]
    gone = LocalEmbedder(f"http://127.0.0.1:{port}", "small")
    server.shutdown()
    server.server_close()
    assert not gone.ready()
    with pytest.raises(MemoryFailure):
        gone.embed(["x"])


@pytest.mark.parametrize(
    "url",
    [
        "https://127.0.0.1:1",
        "http://example.com:80",
        "http://localhost:8000",
        "http://127.0.0.1",
        "http://10.0.0.1:8000",
        "http://0.0.0.0:8000",
        "http://user" + ":word@127.0.0.1:1",
        "http://127.0.0.1:1/?key=x",
        "http://127.0.0.1.example.com:1",
        "http://127.0.0.1@example.com:1",
        "file:///etc/passwd",
        "",
    ],
)
def test_only_an_address_of_this_machine_is_taken(url: str) -> None:
    with pytest.raises(MemoryFailure):
        LocalEmbedder(url, "small")


def test_the_usual_addresses_are_taken() -> None:
    for url in ("http://127.0.0.1:8000", "http://127.0.0.1:8000/api", "http://[::1]:8000"):
        assert LocalEmbedder(url, "small").name == "small"
