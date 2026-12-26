"""What may be in the archive (plan §16.6, card M8.1). One list: the build and the checks read it."""

from __future__ import annotations

import subprocess
import tomllib
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

PACKAGING = Path(__file__).resolve().parent
ROOT = PACKAGING.parent


class Refused(Exception):
    """A stop with a code the person can look up. Nothing is written when it is raised."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


@dataclass(frozen=True)
class Member:
    """One file of the archive. Its bytes come from `source` or from `data`."""

    arcname: str
    executable: bool
    source: Path | None = None
    data: bytes | None = None

    def bytes(self) -> bytes:
        if self.data is not None:
            return self.data
        if self.source is None:
            raise Refused("ERR_MEMBER", f"{self.arcname} has neither bytes nor a file")
        return self.source.read_bytes()


@cache
def manifest() -> dict[str, Any]:
    with (PACKAGING / "manifest.toml").open("rb") as handle:
        return tomllib.load(handle)


def forbidden_reason(name: str) -> str | None:
    """Why `name` (a path inside the archive, with `/`) may not ship, or None when it may."""
    data = manifest()["contents"]
    parts = name.split("/")
    for part in parts[:-1]:
        if part in data["forbidden_parts"]:
            return f"a folder named {part} holds tests, fixtures, caches or secrets"
    base = parts[-1]
    if base in data["forbidden_names"]:
        return f"{base} is a test program or a private file"
    for suffix in data["forbidden_suffixes"]:
        if base.endswith(suffix):
            return f"files ending in {suffix} are not shipped"
    for prefix in data["forbidden_prefixes"]:
        if name.startswith(prefix):
            return f"nothing below {prefix} is shipped by this release"
    if base in data["forbidden_parts"]:
        return f"{base} is a folder of tests, fixtures, caches or secrets"
    return None


def command_name() -> str:
    """The name of the command line, from brand.toml (the one place that holds the product name)."""
    with (ROOT / "brand.toml").open("rb") as handle:
        return str(tomllib.load(handle)["command"])


def program_schema(root: Path) -> int:
    """The newest ledger migration this tree knows, by the number at the start of its file name."""
    numbers = [int(path.name[:4]) for path in (root / "crates/harness-ledger/schema").glob("*.sql")]
    if not numbers:
        raise Refused("ERR_SCHEMA", "no ledger migrations under crates/harness-ledger/schema")
    return max(numbers)


def commit_of(root: Path) -> str:
    """The commit this tree was made from, or a plain words when it is not a checkout."""
    done = subprocess.run(
        ["git", "-C", str(root), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        check=False,
    )
    return done.stdout.strip() if done.returncode == 0 else "not a git checkout"


def _walk(folder: Path, skip: set[str]) -> list[Path]:
    found: list[Path] = []
    for path in sorted(folder.rglob("*")):
        if any(part in skip for part in path.relative_to(folder).parts):
            continue
        if path.is_file():
            found.append(path)
    return found


def plan(
    root: Path,
    kernel: Path,
    extra: tuple[tuple[str, Path], ...] | list[tuple[str, Path]] = (),
    version: str | None = None,
) -> list[Member]:
    """The members of the archive, sorted by name. Refuses before anything is written."""
    data = manifest()
    release = data["release"]
    skip = set(data["contents"]["skip_caches"])
    found: dict[str, Member] = {}

    def add(member: Member) -> None:
        reason = forbidden_reason(member.arcname)
        if reason is not None:
            raise Refused("ERR_FORBIDDEN", f"{member.arcname}: {reason}")
        if member.arcname in found:
            raise Refused("ERR_DUPLICATE", f"{member.arcname} is in the archive twice")
        found[member.arcname] = member

    add(Member("bin/harness-kernel", True, source=kernel))
    add(Member(f"bin/{command_name()}", True, data=launcher_bytes()))
    add(Member("release.json", False, data=release_bytes(root, version or release["version"])))
    for name in data["contents"]["top_files"]:
        if name == "release.json":
            continue
        source = root / name
        if source.is_file():
            add(Member(name, False, source=source))
    for tree in data["contents"]["trees"]:
        for path in _walk(root / tree, skip):
            add(Member(path.relative_to(root).as_posix(), False, source=path))
    python_root = root / "python"
    for package in sorted(python_root.glob(f"{data['contents']['python_prefix']}*")):
        if package.is_dir():
            for path in _walk(package, skip):
                add(Member(path.relative_to(root).as_posix(), False, source=path))
    for package in sorted((root / "packages").glob("*")):
        manifest_file = package / "package.json"
        if manifest_file.is_file():
            add(Member(manifest_file.relative_to(root).as_posix(), False, source=manifest_file))
        if (package / "src").is_dir():
            for path in _walk(package / "src", skip):
                add(Member(path.relative_to(root).as_posix(), False, source=path))
    for name, source in extra:
        add(Member(name, False, source=source))
    return [found[name] for name in sorted(found)]


def launcher_bytes() -> bytes:
    """The command line's launcher: it starts the program of its own installation, and nothing else."""
    template = (PACKAGING / "launcher.sh.tmpl").read_text(encoding="utf-8")
    text = template.replace("@ENTRY@", manifest()["release"]["entry"])
    return text.encode("utf-8")


def release_bytes(root: Path, version: str) -> bytes:
    """release.json: the facts a program and a person need about this archive."""
    import json

    release = manifest()["release"]
    compat = manifest()["compat"]
    facts = {
        "name": command_name(),
        "version": version,
        "channel": release["channel"],
        "platform": release["platform"],
        "default_profile_version": release["default_profile_version"],
        "program_schema": program_schema(root),
        "node_min": compat["node_min"],
        "python": compat["python"],
        "commit": commit_of(root),
        "not_supported": compat["not_supported"],
    }
    return (json.dumps(facts, indent=2, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
