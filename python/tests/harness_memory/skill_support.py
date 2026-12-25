"""Skills for the tests, as people write them."""

from __future__ import annotations

import hashlib
import itertools
import json
import shutil
import subprocess
from pathlib import Path

from harness_memory.curator import Catalog, Shelf
from harness_memory.vault.index import Json
from harness_protocol.canonical import canonical_sha256
from harness_protocol.reader import JsonValue
from tests.harness_memory.memory_support import PATIENCE_S, Lab
from tests.harness_protocol.client_support import kernel_binary

DEFAULTS = Path(__file__).parents[3] / "defaults" / "skills"
_versions = itertools.count(1)


def made_skill(
    root: Path,
    name: str,
    description: str = "Does something.",
    body: str = "# Text\n",
    header: str = "",
    folder: str = "",
) -> Path:
    """Writes one skill below `root` and gives its folder."""
    place = root / (folder or name)
    place.mkdir(parents=True, exist_ok=True)
    text = f"---\nname: {name}\ndescription: {description}\n{header}---\n{body}"
    (place / "SKILL.md").write_text(text, encoding="utf-8")
    return place


def catalog_of(root: Path, accounts: dict[str, Json] | None = None) -> Catalog:
    """The skills below `root`, without a store."""
    shelf = Shelf()
    for place in sorted(root.iterdir()):
        shelf.take(root, place.name, skill_id=f"skill.{place.name}", source="built-in")
    return Catalog(shelf, accounts or {})


def model_with_a_tokenizer(models: Path) -> str:
    """A model below `models` whose tokenizer makes one token of each word. Gives its ID."""
    folder = models / "maker" / "words"
    folder.mkdir(parents=True)
    tokenizer: Json = {
        "version": "1.0", "truncation": None, "padding": None, "added_tokens": [],
        "normalizer": None, "pre_tokenizer": {"type": "WhitespaceSplit"},
        "post_processor": None, "decoder": None,
        "model": {"type": "WordLevel", "vocab": {"?": 0}, "unk_token": "?"},
    }  # fmt: skip
    (folder / "tokenizer.json").write_text(json.dumps(tokenizer))
    return "maker/words"


def words_in(text: str) -> int:
    """A counter for tests that are not about the budget."""
    return len(text.split())


def account(state: str = "active", *, uses: int = 0, pinned: bool = False) -> Json:
    """The part of an account that the catalog reads."""
    return {"state": state, "pinned": pinned, "invocations_30d": uses}


def promoted(
    lab: Lab,
    artifact: str,
    *,
    name: str = "",
    description: str = "Does something.",
    body: str = "# Text\n",
    header: str = "",
    more: dict[str, str] | None = None,
    kind: str = "skill",
    ring: str = "ring_2a",
    is_live: bool = True,
) -> Path:
    """Puts a skill into the store of the running kernel and makes it live, as the gate will do. The
    kernel stages it, and the switch is the one of the store. Gives the live folder."""
    candidate = lab.home / "candidates" / artifact
    shutil.rmtree(candidate, ignore_errors=True)
    made_skill(candidate.parent, name or artifact, description, body, header, artifact)
    for path, text in (more or {}).items():
        (candidate / path).parent.mkdir(parents=True, exist_ok=True)
        (candidate / path).write_text(text)
    found = [path for path in candidate.rglob("*") if path.is_file()]
    paths = sorted(str(path.relative_to(candidate)) for path in found)
    files: list[JsonValue] = []
    for path in paths:
        (candidate / path).chmod(0o644)
        data = (candidate / path).read_bytes()
        files.append(
            {"path": path, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
             "executable": False}
        )  # fmt: skip
    digest = canonical_sha256(files)
    manifest: Json = {
        "artifact_id": artifact, "kind": kind, "ring": ring, "version": f"1.0.{next(_versions)}",
        "sha256": digest, "origin": {"kind": "human", "reference": "test"}, "files": files,
    }  # fmt: skip
    lab.system.call("store.stage_candidate", {"candidate": artifact, "manifest": manifest})
    if is_live:
        probe = kernel_binary().with_name("store-probe")
        with lab.stopped():
            subprocess.run(
                [probe, lab.home / "store", "promote", artifact, digest],
                check=True,
                timeout=PATIENCE_S,
            )
    return lab.home / "store" / "artifacts" / artifact / "live"
