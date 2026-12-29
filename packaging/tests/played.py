"""A model server on this computer for the installed program, and a project for it to work on."""

from __future__ import annotations

import json
import shutil
import subprocess
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

MODEL_ID = "played-model"
MODEL = {"id": MODEL_ID, "context_window": 128_000, "max_output_tokens": 4_096}


def says(text: str, **when: object) -> dict[str, Any]:
    turn = {"chunks": [{"type": "text", "text": text, "delay_ms": 0}], "finish": "stop"}
    return {**turn, "when": when} if when else turn


def calls(tool: str, arguments: dict[str, object], **when: object) -> dict[str, Any]:
    chunks = [
        {"type": "tool_call", "id": f"call-{tool}", "name": tool},
        {"type": "tool_args", "text": json.dumps(arguments)},
    ]
    turn = {"chunks": chunks, "finish": "tool_use"}
    return {**turn, "when": when} if when else turn


@contextmanager
def played_model(folder: Path, turns: list[dict[str, Any]]) -> Iterator[str]:
    """The address of a server that says these turns. It ends with this block."""
    cassette = folder / "cassette.json"
    model = {"id": MODEL_ID, "provider": "played"}
    text = {"cassette_version": 1, "name": "installed", "model": model, "turns": turns}
    cassette.write_text(json.dumps(text), encoding="utf-8")
    node = shutil.which("node")
    assert node is not None
    server = subprocess.Popen(
        [node, str(Path(__file__).with_name("played_model.mjs")), str(cassette)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert server.stdout is not None
        address = server.stdout.readline().strip()
        assert address.startswith("http://127.0.0.1:"), address
        yield f"{address}/v1"
    finally:
        server.communicate(timeout=60)


def set_up(app_home: Path, address: str) -> None:
    """The settings as `models add` writes them, with the sizes that a server could not say."""
    provider = {"id": "played", "dialect": "openai", "base_url": address, "models": [MODEL]}
    settings = {"default": f"played/{MODEL_ID}", "providers": [provider]}
    folder = app_home / "config"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    (folder / "models.json").write_text(json.dumps(settings), encoding="utf-8")


def project(folder: Path) -> Path:
    """A small project of a person, with one commit."""
    folder.mkdir()
    (folder / "σημειώσεις.txt").write_text("ένα\n", encoding="utf-8")
    (folder / "Makefile").write_text("hello:\n\t@echo hello\n", encoding="utf-8")
    git = ["git", "-C", str(folder), "-c", "user.name=t", "-c", "user.email=t"]
    for words in (["init", "-q", "-b", "main"], ["add", "."], ["commit", "-q", "-m", "first"]):
        subprocess.run([*git, *words], check=True, capture_output=True)
    return folder
