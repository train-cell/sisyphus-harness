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
# Python reads this line in the folder of the libraries, and finds the packages of the program:
# four folders up is the folder of the version, whatever it is called.
PYTHON_ROOT = b"../../../../python\n"
# Three numbers of plain digits: `\d` would take the digits of every script.
NUMBER = r"(?:0|[1-9][0-9]{0,5})"
VERSION = re.compile(rf"{NUMBER}\.{NUMBER}\.{NUMBER}")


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
    in_a_task = any(name.startswith(prefix) for prefix in data["task_worlds"])
    for part in parts[:-1]:
        if in_a_task and part in ("test", "tests"):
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


@cache
def _brand() -> dict[str, Any]:
    """brand.toml, the one place that holds the product name. Only a checkout has it here."""
    with (ROOT / "brand.toml").open("rb") as handle:
        return tomllib.load(handle)


def command_name() -> str:
    """The name of the command line."""
    return str(_brand()["command"])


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
    page: Path | None = None,
    library: Path | None = None,
    texts: dict[str, str] | None = None,
) -> list[Member]:
    """The members of the archive, sorted by name. Refuses before anything is written. `page` is the
    built Studio, `library` the signed Python libraries when they lie apart from the checkout, and
    `texts` are the files that the release writes about itself."""
    data = manifest()
    release = data["release"]
    skip = set(data["contents"]["skip_caches"])
    stays = tuple(data["contents"]["not_of_trees"])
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
            name = path.relative_to(root).as_posix()
            if not name.startswith(stays):
                add(Member(name, False, source=path))
    python_root = root / "python"
    for package in sorted(python_root.glob(f"{data['contents']['python_prefix']}*")):
        if package.is_dir():
            for path in _walk(package, skip):
                name = path.relative_to(root).as_posix()
                if not name.startswith(stays):
                    add(Member(name, False, source=path))
    for package in sorted((root / "packages").glob("*")):
        manifest_file = package / "package.json"
        if manifest_file.is_file():
            add(Member(manifest_file.relative_to(root).as_posix(), False, source=manifest_file))
        for folder in data["contents"]["package_folders"]:
            for path in _walk(package / folder, skip | set(data["contents"]["skip_sources"])):
                add(Member(path.relative_to(root).as_posix(), False, source=path))
    if modules is not None:
        for member in _modules_members(root, modules, skip):
            add(member)
        mapping = workspace_links(modules)
        add(Member("workspaces.json", False, data=_json_bytes(mapping)))
    if page is not None:
        if not (page / "index.html").is_file():
            raise Refused("ERR_PAGE", f"{page} holds no built page of the Studio")
        for path in _walk(page, skip):
            name = data["contents"]["page"] + path.relative_to(page).as_posix()
            add(Member(name, False, source=path))
    if (root / data["contents"]["library"]).is_dir():
        for member in runtime_members(root, skip, library):
            add(member)
        add(Member(data["contents"]["library"] + "program.pth", False, data=PYTHON_ROOT))
    for name, text in (texts or {}).items():
        add(Member(name, False, data=text.encode("utf-8")))
    for name, source in extra:
        # A file of the bin folder is a program that the kernel starts: it carries the execute bit.
        add(Member(name, name.startswith("bin/"), source=source))
    return [found[name] for name in sorted(found)]


def _key(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def _requirement_name(line: str) -> str:
    return re.split(r"[\s<>=!~;\[(]", line.strip(), maxsplit=1)[0]


def runtime_distributions(root: Path) -> list[tuple[str, str, Path]]:
    """The libraries the program needs at run time: the dependencies of the project, those that the
    manifest of the release adds, and, below them, the dependencies of those. The rest of the
    development group is not among them. Returns (name, version, folder of its dist-info), sorted by
    name."""
    library = root / manifest()["contents"]["library"]
    with (root / "pyproject.toml").open("rb") as handle:
        dependencies = tomllib.load(handle)["project"]["dependencies"]
    folders = {
        _key(Distribution.at(path).metadata["Name"]): path
        for path in sorted(library.glob("*.dist-info"))
    }
    closure: dict[str, tuple[str, str, Path]] = {}
    also = manifest()["contents"]["library_also"]
    queue = [_key(_requirement_name(item)) for item in [*dependencies, *also]]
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


def runtime_members(root: Path, skip: set[str], library: Path | None = None) -> list[Member]:
    """The files of the runtime libraries, as their records list them. Scripts, caches and anything
    that lies outside the folder of the libraries are left out."""
    data = manifest()["contents"]
    library = library or root / data["library"]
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
    package's manifest and source. What a package keeps for its own makers is left out: at its top
    its documents, examples and hidden files, and tests everywhere. Below its top nothing else is,
    because a library can load a hidden file or a folder `doc` of its own."""
    tree = modules / "node_modules"
    never_loaded = tuple(manifest()["contents"]["skip_module_endings"])
    found: list[Member] = []
    for dirpath, dirnames, filenames in os.walk(tree, followlinks=False):
        here = Path(dirpath)
        inside = here.relative_to(tree).parts
        is_top = is_package(inside)
        kept = []
        for name in sorted(dirnames):
            if name in skip or not _ships(name, is_top, inside):
                continue
            if (here / name).is_symlink():
                if inside == ("@harness",):
                    found += _workspace_members(root, here / name, skip)
                continue
            kept.append(name)
        dirnames[:] = kept
        for name in sorted(filenames):
            path = here / name
            if path.is_symlink() or name in skip or not inside:
                continue
            if is_top and name.startswith("."):
                continue
            arcname = "node_modules/" + path.relative_to(tree).as_posix()
            if arcname.endswith(never_loaded):
                continue
            found.append(Member(arcname, path.stat().st_mode & 0o100 != 0, source=path))
    return found


def is_package(parts: tuple[str, ...]) -> bool:
    """Whether a folder below `node_modules` is the top of a package: the folder below the last
    `node_modules`, or the one below that when a scope lies between."""
    last = max((n + 1 for n, part in enumerate(parts) if part == "node_modules"), default=0)
    tail = parts[last:]
    return len(tail) == (2 if tail and tail[0].startswith("@") else 1)


def _ships(name: str, is_top: bool, inside: tuple[str, ...]) -> bool:
    """Whether the folder `name` of the folder `inside` of node_modules goes into the archive."""
    data = manifest()["contents"]
    if not inside:
        return not name.startswith(".")
    if name in data["skip_tests"]:
        return False
    if is_top and (name.startswith(".") or name in data["skip_modules"]):
        return False
    # Programs for other computers: a library has one for each kind.
    return inside[-1] != "prebuilds" or name == data["prebuilds"]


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


def _built_with(root: Path) -> dict[str, str]:
    """The versions that this tree is built and tested with, from the files that ask for them."""
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    cargo = tomllib.loads((root / "Cargo.toml").read_text(encoding="utf-8"))
    project = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8"))
    return {
        "rust": cargo["workspace"]["package"]["rust-version"],
        "node": package["engines"]["node"],
        "pnpm": package["packageManager"].removeprefix("pnpm@"),
        "python": project["project"]["requires-python"],
        "uv": project["tool"]["uv"]["required-version"],
    }


def release_bytes(root: Path, version: str) -> bytes:
    """release.json: the facts a program and a person need about this archive."""
    if not VERSION.fullmatch(version):
        raise Refused("ERR_VERSION", f"the version {version!r} is not N.N.N")
    release = manifest()["release"]
    compat = manifest()["compat"]
    facts = {
        "name": command_name(),
        # The folder below the home of the person, where the program keeps its data.
        "home_dir": str(_brand()["home_dir"]),
        "version": version,
        "channel": release["channel"],
        "platform": release["platform"],
        "default_profile_version": release["default_profile_version"],
        "program_schema": program_schema(root),
        "node_min": compat["node_min"],
        "python": compat["python"],
        "commit": commit_of(root),
        "not_supported": compat["not_supported"],
        "built_with": _built_with(root),
    }
    return (json.dumps(facts, indent=2, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
