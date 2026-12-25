"""Accounts for the tests of the rules, as the reading of the kernel gives them. The rules are the
real functions; only the numbers of an account are written by the test."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from harness_evolve.homeostasis.account import Account

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
PURPOSE = "Rules for Greek accents in the tokenizer."
SHA = "ab" * 32


def an_account(
    organ_id: str = "tokenizer.greek-rules",
    *,
    state: str = "active",
    since_days: float = 60,
    ring: str | None = "ring_2a",
    **more: Any,
) -> Account:
    """A live declarative plugin, active for 60 days, unless the test says otherwise."""
    values: dict[str, Any] = {
        "organ_id": organ_id,
        "kind": "tokenizer",
        "provenance": "human",
        "executable": ring in ("ring_2b", "ring_1"),
        "ring": ring,
        "state": state,
        "state_since": NOW - timedelta(days=since_days),
        "pinned": False,
        "installed_sha256": SHA,
        "uses": 0,
        "errors": 0,
        "wrong": 0,
        "missed": 0,
        "offered": 10,
        "reported": True,
        "at_work": False,
        "prompt_cost_tokens": 120,
        "avg_prompt_tokens": 120,
        "avg_wall_ms": 900,
        "last_used": None,
        "used_by_job_within_400d": False,
        "holds_secret_use": False,
        "damaged": False,
        "purpose": PURPOSE,
    }
    return Account(**(values | more))
