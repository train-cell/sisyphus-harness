"""The new plugin: from its template, the text of a model, and the kit's judgement (plan §10.7, §12,
H3). The text is data. It can give the plugin its code and its own tests, and nothing else: the
manifest, the rights, the ring and the tests of the template are written here, never by a model.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import unicodedata
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Final

from harness_memory.distill.author import CommandAuthor, Written
from harness_memory.distill.clean import private_in

from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.kinds import TOOLPACK
from harness_evolve.propose.writer import UNFIT, Model

REPO: Final = Path(__file__).resolve().parents[3]
TEMPLATES: Final = REPO / "templates" / "organs"
KIT: Final = REPO / "packages" / "organ-sdk" / "src" / "cli.ts"
# What the model may write. Every other name is refused.
WRITTEN: Final = ("entry.mjs", "cases.json")
# The fewest counted negative cases that a plugin may have (`MIN_NEGATIVE` in the kit).
MIN_NEGATIVE: Final = 10
MOST_LETTERS: Final = 20_000
# A kit that does not finish in this time has not judged the plugin.
KIT_SECONDS: Final = 600
_ADDRESS: Final = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://")
# A plugin names no path above its own folder and no path of the harness: its rings, its policy,
# its configuration and its state, and the kernel's crates. The model's text is data, not a way in.
_HARNESS_PATH: Final = re.compile(
    r"\.\./|(?:^|[\s'\"`(=/])(?:crates|policy|config|state|store)/|harness-(?:guards|kernel|store)"
)
NO_TEXT: Final = "ERR_PLUGIN_TEXT"
KIT_FAILED: Final = "ERR_KIT"


@dataclass(frozen=True, slots=True)
class ToolWish:
    """What the model is asked for. The words of the person are in `capability`, as data."""

    capability: str
    language: str
    cause: str
    kind: str = TOOLPACK
    minimum_negative: int = MIN_NEGATIVE
    files: tuple[str, ...] = WRITTEN

    def named(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True, slots=True)
class Judged:
    """The kit's answer. `passed` is the kit's own verdict, from its exit code."""

    passed: bool
    negative_total: int
    negative_refused: int
    positive_accepted: int
    failed: tuple[str, ...]


class ToolWriter:
    """A program that reads the wish as JSON and answers `{"text", "tokens", "cost_usd"}`, as the
    writers of M4.2 do. What it answers is data, and `files_of` decides whether it is usable."""

    def __init__(
        self,
        command: list[str],
        model: Model,
        *,
        most_usd: float | None = None,
        seconds: float = 600.0,
    ) -> None:
        self._author = CommandAuthor(command, seconds=seconds)
        self.model = model
        self.most_usd = most_usd

    def write(self, wish: ToolWish) -> Written:
        return self._author.ask(wish.named())


def organ_id_of(capability: str) -> str:
    """The name of the plugin: the same capability always has the same name."""
    return f"toolpack-grow-{hashlib.sha256(capability.encode()).hexdigest()[:10]}"


def files_of(answer: str) -> dict[str, bytes]:
    """The files that the model wrote, or the reason why they are not usable. A text that does not
    fit is refused and never repaired."""
    try:
        told = json.loads(answer)
    except json.JSONDecodeError:
        raise EvolveFailure(NO_TEXT, "the answer of the model is no JSON") from None
    if not isinstance(told, dict) or sorted(told) != sorted(WRITTEN):
        raise EvolveFailure(NO_TEXT, f"wanted exactly the files {', '.join(WRITTEN)}")
    if not all(isinstance(value, str) for value in told.values()):
        raise EvolveFailure(NO_TEXT, "each file must be text")
    files = {name: told[name].encode() for name in WRITTEN}
    for name, text in told.items():
        if len(text) > MOST_LETTERS:
            raise EvolveFailure(UNFIT, f"{name} has more than {MOST_LETTERS} letters")
        if found := private_in(text):
            raise EvolveFailure(UNFIT, f"the text of the model has {', '.join(found)} in it")
        if _ADDRESS.search(text):
            raise EvolveFailure(UNFIT, "the text of the model has an address in it")
        if _HARNESS_PATH.search(text):
            raise EvolveFailure(UNFIT, "the text of the model names a path of the harness")
        if not all(_is_ours(letter) for letter in text):
            raise EvolveFailure(UNFIT, "wanted text in Greek or Latin letters only")
    return files


def _is_ours(letter: str) -> bool:
    """Greek and Latin letters, and every sign that is no letter (as `writer._is_ours` does)."""
    return not letter.isalpha() or unicodedata.name(letter, "").startswith(("GREEK", "LATIN"))


def folder_for(app_home: Path, organ_id: str, wish: ToolWish, files: Mapping[str, bytes]) -> Path:
    """The plugin in a folder of its own, from the template: its manifest, its README and its test
    of the text are ours, and its code and its cases are the model's."""
    template = TEMPLATES / f"{wish.kind}_template"
    folder = app_home / "candidates" / organ_id
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(mode=0o700, parents=True)
    for source in template.iterdir():
        if source.name not in ("organ.json", "README.md", "text-test.json", *WRITTEN):
            if source.is_file():
                shutil.copy2(source, folder / source.name)
    manifest = _manifest(json.loads((template / "organ.json").read_text()), organ_id, wish)
    (folder / "organ.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
    (folder / "README.md").write_text(_readme(wish))
    (folder / "text-test.json").write_text(
        json.dumps({"files": ["README.md"], "must_contain": ["Εργαλείο"], "must_not_contain": []})
    )
    for name, content in files.items():
        (folder / name).write_bytes(content)
    return folder


def _manifest(template: dict[str, Any], organ_id: str, wish: ToolWish) -> dict[str, Any]:
    """The template's manifest with this plugin's name and purpose. Its rights are those of the
    entry program alone: it runs in the sandbox with `process_exec` and nothing more."""
    manifest = dict(template)
    manifest["organ_id"] = organ_id
    manifest["purpose"] = f"Εργαλείο για: {wish.capability}"[:200]
    manifest["permissions"] = [{"permission": "process_exec", "scopes": ["entry.mjs"]}]
    manifest["tests"] = [
        {
            "test_id": "text-1",
            "description": "Ελέγχει ότι το README λέει ότι είναι εργαλείο",
            "command": ["organ-sdk", "text-test", "text-test.json"],
        }
    ]
    return manifest


def _readme(wish: ToolWish) -> str:
    return f"# Εργαλείο\n\nΕργαλείο για: {wish.capability}\n"


def judge(folder: Path, scratch: Path, kernel_bin: Path) -> Judged:
    """The kit runs on the folder, with a kernel of its own. The kit writes its report to a file in
    the scratch folder, and the exit code says whether every check passed."""
    report = scratch / "report.json"
    env = {**os.environ, "HARNESS_KERNEL_BIN": str(kernel_bin)}
    done = subprocess.run(
        ["node", str(KIT), "check", str(folder), "--out", str(report)],
        cwd=REPO,
        env=env,
        capture_output=True,
        text=True,
        timeout=KIT_SECONDS,
        check=False,
    )
    if done.returncode not in (0, 1) or not report.is_file():
        raise EvolveFailure(KIT_FAILED, done.stderr.strip()[-300:] or "the kit did not run")
    told = json.loads(report.read_text())
    failed = tuple(check["id"] for check in told["checks"] if not check["ok"])
    return Judged(
        passed=done.returncode == 0,
        negative_total=int(told["negative_total"]),
        negative_refused=int(told["negative_refused"]),
        positive_accepted=int(told["positive_accepted"]),
        failed=failed,
    )
