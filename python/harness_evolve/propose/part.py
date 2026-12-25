"""One part of the harness that a change may be about: a version with its files, as it is used now.

The files of the store are read again and compared with their manifest. When a person has changed
one by hand, the part is theirs and nobody here proposes anything for it (plan §10.4).
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

from harness_memory.curator.desk import DEFAULTS
from harness_memory.errors import MemoryFailure
from harness_memory.vault.files import read_below
from harness_protocol.canonical import canonical_sha256
from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json

POLICY: Final = "context_policy"
RULE: Final = "prompt_module"
SKILL: Final = "skill"
FILE_OF: Final = {POLICY: "compaction.json", RULE: "RULE.md", SKILL: "SKILL.md"}
EDITED: Final = "ERR_EDITED_BY_HAND"
# What a measurement has found for one model (`harness_evolve.flaglab`). Nothing of it comes with
# the program.
SWITCHES: Final = "flags.for-"
PAGE: Final = 200

# What a model without a measured profile gets (`packages/router/src/profiles/careful.ts`). The
# kernel shows the same file to the critic.
_CAREFUL_FILE: Final = DEFAULTS.parent / "policies" / "compaction.json"
CAREFUL: Final[Json] = json.loads(_CAREFUL_FILE.read_text(encoding="utf-8"))


@dataclass(frozen=True, slots=True)
class Part:
    artifact_id: str
    kind: str
    version: str
    # None: the store has no version in use.
    sha256: str | None
    files: Mapping[str, bytes]
    # It comes with the program, so it is in use all the same.
    is_built_in: bool = False
    executable: frozenset[str] = field(default_factory=frozenset)

    @property
    def is_in_use(self) -> bool:
        return self.sha256 is not None or self.is_built_in

    @property
    def text(self) -> str:
        """The main file as text, or nothing when there is none yet."""
        return self.files.get(FILE_OF[self.kind], b"").decode()


def files_of(files: Mapping[str, bytes], executable: frozenset[str] = frozenset()) -> list[Json]:
    """The files as a manifest lists them. Their digest is the digest of the version."""
    return [
        {
            "path": path,
            "sha256": hashlib.sha256(files[path]).hexdigest(),
            "bytes": len(files[path]),
            "executable": path in executable,
        }
        for path in sorted(files)
    ]


def digest_of(files: Mapping[str, bytes], executable: frozenset[str] = frozenset()) -> str:
    return canonical_sha256(files_of(files, executable))


def of_model(model_id: str | None) -> str:
    """A short name for a model. Its own name can have signs that no artifact may have."""
    return hashlib.sha256((model_id or "every model").encode()).hexdigest()[:24]


def part_of(system: KernelClient, app_home: Path, artifact_id: str, kind: str) -> Part:
    """The part as it is now: the live version of the store, or what comes with the program."""
    # The kernel compares the files with the digest that was promoted.
    drift = system.call("store.check_drift", {"artifact_id": artifact_id})
    promoted = drift["promoted"]
    if promoted is None:
        return built_in(artifact_id, kind)
    if drift["drifted"]:
        raise EvolveFailure(EDITED, f"{artifact_id} was changed by hand, so it is left alone")
    manifest = system.call("store.get_manifest", {"artifact_id": artifact_id, "sha256": promoted})
    if manifest["kind"] != kind:
        raise EvolveFailure("ERR_PART", f"{artifact_id} is no {kind}")
    root = app_home / "store" / "artifacts"
    files: dict[str, bytes] = {}
    for one in manifest["files"]:
        try:
            files[one["path"]], _ = read_below(root, f"{artifact_id}/live/{one['path']}")
        except MemoryFailure:
            raise EvolveFailure(EDITED, f"{artifact_id} changes at this moment") from None
    executable = frozenset(one["path"] for one in manifest["files"] if one["executable"])
    if digest_of(files, executable) != promoted:
        raise EvolveFailure(EDITED, f"{artifact_id} changes at this moment")
    return Part(artifact_id, kind, manifest["version"], promoted, files, executable=executable)


def listed(system: KernelClient) -> Iterator[tuple[str, str | None]]:
    """Every part of the store, with the version in use."""
    cursor = None
    while True:
        page = system.call("store.list_artifacts", {"limit": PAGE, "cursor": cursor})
        for one in page["items"]:
            yield one["artifact_id"], one["current_sha256"]
        cursor = page["next_cursor"]
        if cursor is None:
            return


def version_files(app_home: Path, manifest: Json) -> dict[str, bytes]:
    """The files of one version in the store, as its manifest lists them."""
    root = app_home / "store" / "artifacts"
    folder = f"{manifest['artifact_id']}/versions/{manifest['sha256']}"
    files: dict[str, bytes] = {}
    for one in manifest["files"]:
        try:
            files[one["path"]], _ = read_below(root, f"{folder}/{one['path']}")
        except MemoryFailure:
            raise EvolveFailure(EDITED, f"{manifest['artifact_id']} cannot be read") from None
    wanted = [{**one, "executable": False} for one in manifest["files"]]
    if files_of(files) != sorted(wanted, key=lambda one: str(one["path"])):
        raise EvolveFailure(EDITED, f"{manifest['artifact_id']} is not what its manifest says")
    return files


def built_in(artifact_id: str, kind: str) -> Part:
    """What comes with the program, or a part without files when it has none of this name."""
    files: dict[str, bytes] = {}
    if kind == POLICY and not artifact_id.startswith(SWITCHES):
        files = {FILE_OF[POLICY]: _CAREFUL_FILE.read_bytes()}
    elif kind == SKILL:
        folder = DEFAULTS / artifact_id.removeprefix("skill.")
        files = {
            str(path.relative_to(folder)): path.read_bytes()
            for path in sorted(folder.rglob("*"))
            if path.is_file()
        }
    return Part(artifact_id, kind, "1.0.0", None, files, is_built_in=bool(files))


def next_version(version: str) -> str:
    """As the learning counts (`packages/runtime/src/learning/shelf.ts`)."""
    major, minor = [*version.split("."), "0", "0"][:2]
    return f"{major}.{int(minor) + 1}.0"
