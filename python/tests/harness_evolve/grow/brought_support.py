"""A plugin that a person brings, as `plugin add` gives it to the engine. The files are those of the
template that everybody begins with, so nobody of ours has written them for a test."""

from __future__ import annotations

import json
import shutil
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from harness_evolve.grow.brought import Bringer, Brought, brought_in
from harness_evolve.propose.part import digest_of, files_of
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import Desk
from tests.harness_protocol.client_support import REPO_ROOT

TEMPLATE = REPO_ROOT / "templates" / "organs" / "toolpack_template"
PACK = "toolpack-template"
CASE = "plugin-0123456789abcdef0123456789abcdef"


def of_the_template(**changed: str) -> dict[str, bytes]:
    """The files of the template. `changed`: other words for one of them, by its name without what
    stands behind the point."""
    files = {one.name: one.read_bytes() for one in sorted(TEMPLATE.iterdir()) if one.is_file()}
    names = {name.partition(".")[0]: name for name in files}
    return files | {names[one]: text.encode() for one, text in changed.items()}


def with_cases(number: int) -> dict[str, bytes]:
    """The template with only so many of its positive cases."""
    cases = json.loads(of_the_template()["cases.json"])
    return of_the_template(cases=json.dumps({**cases, "positive": cases["positive"][:number]}))


def what_of(files: Mapping[str, bytes], candidate: str, **more: Any) -> Json:
    organ = json.loads(files["organ.json"])
    manifest = {
        "artifact_id": organ["organ_id"],
        "kind": "mcp_policy",
        "ring": organ["ring"],
        "version": organ["version"],
        "sha256": digest_of(files),
        "origin": {"kind": "imported", "reference": "a folder", "license": "MIT"},
        "files": files_of(files),
    }
    said: Json = {
        "candidate": candidate,
        "manifest": manifest,
        "case_id": CASE,
        "language": "en",
        "provider_id": "local",
        "usd_per_mtok": 0,
        "weakness": "A plugin of somebody else, with the licence MIT.",
        "change": "Adds toolpack-template. It asks for these rights, and no others: process_exec.",
    }
    return said | more


def laid(desk: Desk, files: Mapping[str, bytes], candidate: str = "plugin-1", **more: Any) -> Path:
    """The folder and the file as the command of the person lays them, and the place of the file."""
    folder = desk.home / "candidates" / candidate
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(mode=0o700, parents=True)
    for name, content in files.items():
        (folder / name).write_bytes(content)
    place = desk.home.parent / f"{candidate}.json"
    place.write_text(json.dumps(what_of(files, candidate, **more)), encoding="utf-8")
    return place


def bringer(desk: Desk, files: Mapping[str, bytes] | None = None, **more: Any) -> Bringer:
    brought: Brought = brought_in(laid(desk, files or of_the_template(), **more))
    return Bringer(desk.system, desk.home, desk.clock, brought)
