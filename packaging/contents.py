"""What may be in the archive (plan §16.6, card M8.1). One list, read by build and checks."""

from __future__ import annotations

import json
import os
import re
import subprocess
import tomllib
from dataclasses import dataclass
from functools import cache
from importlib.metadata import Distribution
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

    def size(self) -> int:
        if self.data is not None:
            return len(self.data)
        if self.source is None:
            raise Refused("ERR_MEMBER", f"{self.arcname} has neither bytes nor a file")
        return self.source.stat().st_size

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
    # The folder of the libraries is `.venv`, and that folder is allowed only for them.
    scanned = name[len(data["library"]) :] if name.startswith(data["library"]) else name
    parts = scanned.split("/")
    in_templates = name.startswith(data["demo_templates"])
    for part in parts[:-1]:
        if in_templates and part in ("test", "tests"):
            continue
        if part in data["forbidden_parts"]:
            return f"a folder named {part} holds tests, fixtures, caches or secrets"
    base = parts[-1]
    if ".venv" in parts[:-1] and not name.startswith(data["library"]):
        return "a folder named .venv holds the libraries of this computer only"
    if base in data["forbidden_names"]:
        return f"{base} is a test program or a private file"
    for suffix in data["forbidden_suffixes"]:
        if base.endswith(suffix):
            return f"files ending in {suffix} are not shipped"
    allowed = any(name.startswith(prefix) for prefix in data["allowed_prefixes"])
    for prefix in data["forbidden_prefixes"]:
        if allowed:
            break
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
    modules: Path | None = None,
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
    if modules is not None:
        for member in _modules_members(root, modules, skip):
            add(member)
        mapping = workspace_links(modules)
        add(Member("workspaces.json", False, data=_json_bytes(mapping)))
    if (root / data["contents"]["library"]).is_dir():
        for member in runtime_members(root, skip):
            add(member)
    for name, source in extra:
        # A file of the bin folder is a program that the kernel starts: it carries the execute bit.
        add(Member(name, name.startswith("bin/"), source=source))
    return [found[name] for name in sorted(found)]


def _key(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def _requirement_name(line: str) -> str:
    return re.split(r"[\s<>=!~;\[(]", line.strip(), maxsplit=1)[0]


def runtime_distributions(root: Path) -> list[tuple[str, str, Path]]:
    """The libraries the program needs at run time: the dependencies of the project and, below
    them, the dependencies of those. The development group is not among them. Returns
    (name, version, folder of its dist-info), sorted by name."""
    library = root / manifest()["contents"]["library"]
    with (root / "pyproject.toml").open("rb") as handle:
        dependencies = tomllib.load(handle)["project"]["dependencies"]
    folders = {
        _key(Distribution.at(path).metadata["Name"]): path
        for path in sorted(library.glob("*.dist-info"))
    }
    closure: dict[str, tuple[str, str, Path]] = {}
    queue = [_key(_requirement_name(item)) for item in dependencies]
    while queue:
        key = queue.pop()
        if key in closure:
            continue
        if key not in folders:
            raise Refused("ERR_RUNTIME", f"{key} is not installed here: run scripts/setup.sh")
        dist = Distribution.at(folders[key])
        closure[key] = (dist.metadata["Name"], dist.version, folders[key])
        for requirement in dist.requires or []:
            if "extra ==" not in requirement:
                queue.append(_key(_requirement_name(requirement)))
    return sorted(closure.values(), key=lambda item: item[0].lower())


def runtime_members(root: Path, skip: set[str]) -> list[Member]:
    """The files of the runtime libraries, as their records list them. Scripts, caches and anything
    that lies outside the folder of the libraries are left out."""
    data = manifest()["contents"]
    library = root / data["library"]
    members: list[Member] = []
    for name, _version, folder in runtime_distributions(root):
        dist = Distribution.at(folder)
        for item in dist.files or []:
            relative = item.as_posix()
            parts = relative.split("/")
            if ".." in parts or any(part in skip for part in parts) or relative.endswith(".pyc"):
                continue
            source = library / relative
            if not source.is_file():
                raise Refused(
                    "ERR_RUNTIME", f"{relative} of {name} is missing: run scripts/setup.sh"
                )
            members.append(Member(data["library"] + relative, False, source=source))
    return members


def _modules_members(root: Path, modules: Path, skip: set[str]) -> list[Member]:
    """The production dependencies as real files. Links of the workspace become copies of the
    package's manifest and source; a folder of tests, examples or docs is left out."""
    skip_folders = set(manifest()["contents"]["skip_modules"])
    tree = modules / "node_modules"
    found: list[Member] = []
    for dirpath, dirnames, filenames in os.walk(tree, followlinks=False):
        here = Path(dirpath)
        kept = []
        for name in sorted(dirnames):
            if name in skip_folders or name in skip or name.startswith("."):
                continue
            if (here / name).is_symlink():
                if here.relative_to(tree).as_posix() == "@harness":
                    found += _workspace_members(root, here / name, skip)
                continue
            kept.append(name)
        dirnames[:] = kept
        for name in sorted(filenames):
            path = here / name
            if name.startswith(".") or path.is_symlink():
                continue
            arcname = "node_modules/" + path.relative_to(tree).as_posix()
            found.append(Member(arcname, path.stat().st_mode & 0o100 != 0, source=path))
    return found


def _json_bytes(value: object) -> bytes:
    return (json.dumps(value, indent=2, sort_keys=True) + "\n").encode("utf-8")


def workspace_links(modules: Path) -> dict[str, str]:
    """The workspace packages of the production folder: `@harness/<name>` -> `packages/<name>` or
    `vendor/<name>`, as the links of node_modules/@harness point at them. Node refuses the types
    of a file under node_modules, so the archive keeps each package at its own place, and the
    installer makes the link."""
    found: dict[str, str] = {}
    folder = modules / "node_modules" / "@harness"
    if not folder.is_dir():
        return found
    for link in sorted(folder.iterdir()):
        if not link.is_symlink():
            continue
        where = "/".join(link.readlink().parts[-2:])
        if not re.fullmatch(r"(packages|vendor)/[A-Za-z0-9._-]+", where):
            raise Refused(
                "ERR_WORKSPACE", f"{link.name} links to {where}, not to packages/ or vendor/"
            )
        found[f"@harness/{link.name}"] = where
    return found


def _workspace_members(root: Path, link: Path, skip: set[str]) -> list[Member]:
    """The files of a workspace package that lies outside `packages/`: its manifest and its source,
    at the place it has in the checkout. A package under `packages/` is planned with that folder."""
    where = "/".join(link.readlink().parts[-2:])
    if where.startswith("packages/"):
        return []
    target = root / where
    if not target.is_dir() or not (target / "package.json").is_file():
        return []
    if target.name == "web" or not (target / "src").is_dir():
        return []
    found = [Member(f"{where}/package.json", False, source=target / "package.json")]
    for path in _walk(target / "src", skip):
        found.append(Member(path.relative_to(root).as_posix(), False, source=path))
    return found


def launcher_bytes() -> bytes:
    """The launcher of the command line: it starts the program beside it, and nothing else."""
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
