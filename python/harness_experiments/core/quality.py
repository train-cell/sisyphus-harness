"""How well this checkout finds notes: Hit@5 in Greek and in English, and whether something comes
back that a model may not see (plan §9.1, scenario B2).

    python -m harness_experiments.core quality     of the checkout that it runs from

The notes and the questions are the second set of the search's own tests, which no rule of the
search was made for. Everything is searched with the usual program and a kernel of its own.
"""

from __future__ import annotations

import json
import os
import secrets
import subprocess
import sys
import tempfile
import tomllib
from collections.abc import Mapping
from dataclasses import asdict
from pathlib import Path
from typing import Any, Final

from harness_memory.search import Retriever
from harness_memory.search.measure import measure
from harness_memory.vault import Claim, Index, Vault
from harness_protocol.client.client import KernelClient

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, alone, kernel_binary, serving, short_base
from harness_experiments.pilot.person import Json

QUESTIONS: Final = ROOT / "python" / "tests" / "harness_memory" / "held-out.toml"
LANGUAGES: Final = ("el", "en")
PROJECT: Final = "proj-notes"
_NOTE: Final = """\
---
id: note-{name}
project: {project}
origin: user
valid_from: 2026-12-01T10:00:00.000Z
title: {title}
---
{body}
"""


def quality() -> Json:
    """The numbers of this checkout, for each language."""
    base = short_base(secrets.token_hex(3))
    with (
        tempfile.TemporaryDirectory(prefix="suite-b-notes-") as folder,
        alone(Path(folder) / "at-work", base),
        serving(Path(folder) / "home", base, kernel_binary(("debug",))) as (home, system),
    ):
        return _measured(home, system)


def measured(env: Mapping[str, str] | None = None) -> Json:
    """The same, by a program of its own: this one keeps the search as it was when it began."""
    command = [sys.executable, "-m", "harness_experiments.core", "quality"]
    around = os.environ if env is None else env
    done = subprocess.run(command, env=around, capture_output=True, text=True, check=False)
    if done.returncode != 0:
        raise ExperimentError("ERR_CORE_QUALITY", done.stderr.strip()[-600:])
    found: Json = json.loads(done.stdout)
    return found


def _measured(home: Path, system: KernelClient) -> Json:
    notes: list[Json] = tomllib.loads(QUESTIONS.read_text(encoding="utf-8"))["note"]
    place = home / "memory" / "10_episodic"
    for language in LANGUAGES:
        for note in notes:
            name = f"{note['id']}-{language}"
            told = {"name": name, "title": note["id"], "body": note[language]}
            (place / language).mkdir(parents=True, exist_ok=True)
            text = _NOTE.format(project=PROJECT, **told)
            (place / language / f"{name}.md").write_text(text, encoding="utf-8")
    vault = Vault(home, Index(system))
    # What a model has said about every subject. It waits for the yes of a person, and none comes.
    waits = [
        vault.remember(
            Claim(project=PROJECT, layer="semantic", title=note["id"], body=f"{note[language]} ;")
        ).note["note_id"]
        for language in LANGUAGES
        for note in notes
    ]
    search = Retriever(vault)
    found: dict[str, Any] = {"waiting": len(waits)}
    for language in LANGUAGES:
        # Questions that need the meaning of a word are for a model of its own. None is set up here.
        questions = [
            (question[language], f"note-{note['id']}-{language}")
            for note in notes
            for question in note["question"]
            if not question.get("meaning", False)
        ]
        one = asdict(
            measure(lambda query: search.search(PROJECT, query), questions, frozenset(waits))
        )
        one.pop("median_ms")
        found[language] = one
    return found
