"""The gate (plan §8.6, §19.5): no arm starts another agent's program without the user's word and
a stated route. Nothing here is started; the gate is only asked."""

from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.adapters import load_arms
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.gate import check_gate

ROUTE = {
    "terms_url": "https://example.com/terms",
    "read_on": "2026-12-23",
    "allows": "a run with the owner's own key",
}
NOBODY: frozenset[str] = frozenset()


def arms_file(path: Path, **entry: Any) -> Path:
    base = {"name": "arm", "version": "1.0.0", "adapter": "generic", "stdin": None}
    path.write_text(json.dumps([base | entry], ensure_ascii=False), encoding="utf-8")
    return path


def refusal(path: Path, allow: frozenset[str] = NOBODY, search: str = "/usr/bin:/bin") -> str:
    with pytest.raises(ArenaError) as refused:
        check_gate(load_arms(path), allow, search)
    return refused.value.code


@pytest.mark.parametrize("adapter", ["codex", "claude_code", "pi", "hermes", "antigravity"])
def test_a_foreign_arm_is_refused_without_allow_live(tmp_path: Path, adapter: str) -> None:
    entry = {"name": adapter, "adapter": adapter, "model_id": "m", "permitted_route": ROUTE}
    path = tmp_path / "arms.json"
    path.write_text(json.dumps([{"version": "1.0.0", **entry}]), encoding="utf-8")

    assert refusal(path) == "ERR_LIVE_NOT_ALLOWED"


@pytest.mark.parametrize(
    "command",
    [
        ["codex", "exec", "{prompt}"],
        ["/opt/tools/claude", "-p", "{prompt}"],
        ["env", "codex", "exec"],
        ["env", "-i", "A=b", "codex"],
        ["sh", "-c", "codex exec 'x'"],
        ["sh", "-c", "cd /work;codex exec x"],
        ["bash", "-lc", "x=$(claude -p hi)"],
        ["nice", "-n", "5", "agy"],
        ["Codex"],
        ["CLAUDE", "-p"],
        ["codex.js"],
        ["npx", "@openai/codex"],
        ["npx", "-y", "@openai/codex@1.2.3"],
        ["npx", "@anthropic-ai/claude-code"],
        ["node", "/lib/node_modules/@earendil-works/pi-coding-agent/dist/cli.js"],
        ["python3", "-m", "hermes_cli"],
        ["codex-cli"],
        ["C:\\tools\\codex.exe"],
    ],
)
def test_a_command_that_names_another_agent_anywhere_is_refused(
    tmp_path: Path, command: list[str]
) -> None:
    assert refusal(arms_file(tmp_path / "arms.json", command=command)) == "ERR_LIVE_NOT_ALLOWED"


@pytest.mark.parametrize(
    "command",
    [
        ["python3", "solve.py", "{prompt}"],
        ["sh", "-c", "python3 solve.py"],
        ["/usr/bin/pip", "list"],
        ["python3", "-c", "import math; print(math.pi)"],
        ["python3", "Βοηθός/λύση.py"],
    ],
)
def test_an_ordinary_command_passes(tmp_path: Path, command: list[str]) -> None:
    check_gate(load_arms(arms_file(tmp_path / "arms.json", command=command)), NOBODY, "/bin")


def test_a_link_with_a_harmless_name_is_followed_to_the_real_program(tmp_path: Path) -> None:
    real = tmp_path / "lib" / "claude-code" / "cli"
    real.parent.mkdir(parents=True)
    real.write_text("#!/bin/sh\n", encoding="utf-8")
    real.chmod(0o755)
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin" / "helper").symlink_to(real)
    path = arms_file(tmp_path / "arms.json", command=["helper"])

    assert refusal(path, search=str(tmp_path / "bin")) == "ERR_LIVE_NOT_ALLOWED"


def test_allow_live_alone_does_not_run_a_foreign_arm(tmp_path: Path) -> None:
    path = arms_file(tmp_path / "arms.json", command=["codex", "exec"])

    assert refusal(path, frozenset({"arm"})) == "ERR_ROUTE_NOT_PERMITTED"


def test_another_arm_that_is_allowed_does_not_open_the_gate(tmp_path: Path) -> None:
    path = arms_file(tmp_path / "arms.json", command=["codex", "exec"], permitted_route=ROUTE)

    assert refusal(path, frozenset({"other"})) == "ERR_LIVE_NOT_ALLOWED"


def test_a_foreign_arm_passes_only_with_allow_live_and_a_stated_route(tmp_path: Path) -> None:
    path = arms_file(tmp_path / "arms.json", command=["codex", "exec"], permitted_route=ROUTE)

    check_gate(load_arms(path), frozenset({"arm"}), "/usr/bin:/bin")


@pytest.mark.parametrize(
    "route",
    [
        "the owner said yes",
        "Not Permitted to run here",
        {},
        {**ROUTE, "terms_url": "http://example.com/terms"},
        {**ROUTE, "terms_url": "https://"},
        {**ROUTE, "terms_url": 3},
        {**ROUTE, "read_on": "yesterday"},
        {**ROUTE, "read_on": (date.today() + timedelta(days=2)).isoformat()},
        {**ROUTE, "allows": "  "},
        {**ROUTE, "extra": "x"},
        {key: value for key, value in ROUTE.items() if key != "allows"},
    ],
)
def test_a_route_is_terms_a_date_and_what_they_allow_not_a_sentence(
    tmp_path: Path, route: object
) -> None:
    path = arms_file(tmp_path / "arms.json", command=["codex"], permitted_route=route)

    with pytest.raises(ArenaError) as refused:
        load_arms(path)

    assert refused.value.code == "ERR_ARM_ROUTE"
