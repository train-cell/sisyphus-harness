"""stands in: a model on this computer, which is outside of us. A small server that says who it is
and gives one answer to every question, and that keeps what it was asked."""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

MODEL = "tiny:1b"
DIGEST = "a" * 64


class PlayedModel(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), _Handler)
        self.asked: list[dict[str, Any]] = []
        self.answer = ""

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server_address[1]}"


class _Handler(BaseHTTPRequestHandler):
    server: PlayedModel

    def log_message(self, *_: object) -> None:
        """Nothing on the screen of the tests."""

    def _say(self, body: bytes, kind: str) -> None:
        self.send_response(200)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        details = {"quantization_level": "Q4_K_M"}
        one = {"name": MODEL, "model": MODEL, "digest": DIGEST, "details": details}
        known: dict[str, dict[str, Any]] = {
            "/v1/models": {"data": [{"id": MODEL, "object": "model", "owned_by": "library"}]},
            "/api/tags": {"models": [one]},
        }
        said = known.get(self.path, {"models": []})
        self._say(json.dumps(said).encode(), "application/json")

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        if self.path == "/api/show":
            self._say(b'{"model_info": {}}', "application/json")
            return
        self.server.asked.append(body)
        usage = {
            "prompt_tokens": 400,
            "completion_tokens": 40,
            "total_tokens": 440,
            "prompt_tokens_details": {"cached_tokens": 0},
        }
        head = {"id": "answer", "object": "chat.completion.chunk", "created": 1, "model": MODEL}
        delta = {"role": "assistant", "content": self.server.answer}
        lines = [
            {**head, "choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
            {**head, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
            {**head, "choices": [], "usage": usage},
        ]
        text = "".join(f"data: {json.dumps(line)}\n\n" for line in lines) + "data: [DONE]\n\n"
        self._say(text.encode(), "text/event-stream")


@contextmanager
def played_model() -> Iterator[PlayedModel]:
    server = PlayedModel()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
