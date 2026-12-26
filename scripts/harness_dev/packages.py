"""Read the license of every dependency from the installed packages (plan §3.2).

A locked package that is missing here has an unknown license. Then the gate stops, except when the
lockfile says that the package belongs to another system; those are listed, not hidden.
"""

from __future__ import annotations

import json
import re
import subprocess
import tomllib
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from importlib import metadata
from pathlib import Path
from typing import Any

from harness_dev.repo import CheckError, tracked_and_new_files
from harness_dev.rust_places import rust_places

OWN_PYTHON = "harness-python"
PYTHON_CLASSIFIERS = {
    "MIT License": "MIT",
    "BSD License": "BSD-3-Clause",
    "Apache Software License": "Apache-2.0",
    "ISC License (ISCL)": "ISC",
    "Python Software Foundation License": "PSF-2.0",
    "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
    "The Unlicense (Unlicense)": "Unlicense",
}
# Free text in the old `License` field of Python packages.
SPELLINGS = {
    "mit license": "MIT",
    "the mit license": "MIT",
    "bsd": "BSD-3-Clause",
    "bsd license": "BSD-3-Clause",
    "bsd 3-clause": "BSD-3-Clause",
    "bsd 3-clause license": "BSD-3-Clause",
    "3-clause bsd license": "BSD-3-Clause",
    "new bsd license": "BSD-3-Clause",
    "bsd 2-clause license": "BSD-2-Clause",
    "apache 2.0": "Apache-2.0",
    "apache license 2.0": "Apache-2.0",
    "apache license, version 2.0": "Apache-2.0",
    "apache software license": "Apache-2.0",
    "isc license": "ISC",
    "mpl 2.0": "MPL-2.0",
    "mozilla public license 2.0": "MPL-2.0",
}


@dataclass(frozen=True)
class Package:
    ecosystem: str
    name: str
    version: str
    license: str | None

    @property
    def label(self) -> str:
        return f"{self.ecosystem}:{self.name}@{self.version}"


def all_of(expressions: Iterable[str]) -> str | None:
    """Every statement about a license counts; the friendliest one does not win."""
    parts = list(dict.fromkeys(expressions))
    if len(parts) > 1:
        parts = [f"({part})" if " " in part else part for part in parts]
    return " AND ".join(parts) or None


def run_json(command: list[str], root: Path) -> Any:
    result = subprocess.run(command, cwd=root, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise CheckError(f"{command[0]} failed: {result.stderr.strip()[-600:]}")
    return json.loads(result.stdout)


def cargo_packages(root: Path) -> list[Package]:
    """Cargo knows the packages for all systems, installed or not. Some crates of ours stop the
    check, and the steps that build ask here first, because a build script runs with all rights:

    - One that no workspace names. No step builds it, tests it or reads its licenses.
    - One behind a link. The list of Ring 0 names the place of the link, and not the free folder
      where its manifest and its build script really are.
    - Two with one name. Cargo knows a crate by its name, its version and its place below its own
      workspace. All workspaces have one build folder, so it can take one of them for the other, and
      the next kernel would be made with the library of an app."""
    root = root.resolve()
    command = ["cargo", "metadata", "--format-version", "1", "--locked", "--offline"]
    found: set[Package] = set()
    named: set[Path] = set()
    ours: dict[str, Path] = {}
    for place in rust_places(root):
        named.add(real_manifest(root, place.manifest))
        data = run_json([*command, "--manifest-path", str(place.manifest)], root)
        members = set(data["workspace_members"])
        for item in data["packages"]:
            name = item["name"]
            if item.get("source"):
                found.add(Package("cargo", name, item["version"], item.get("license")))
                continue
            manifest = real_manifest(root, Path(item["manifest_path"]))
            if ours.setdefault(name, manifest) != manifest:
                raise CheckError(f"two crates are called {name}, and cargo can take one for both")
            if item["id"] in members:
                named.add(manifest)
    for name in tracked_and_new_files(root):
        # On a Mac cargo opens `cargo.toml` too, and tells it with the capital letter.
        if name.rpartition("/")[2].casefold() == "cargo.toml" and root / name not in named:
            raise CheckError(
                f"{name} is in no workspace, so no step looks at it. Name it in the `members` of "
                "the root or of its app. A test that needs a manifest writes it by itself"
            )
    return list(found)


def real_manifest(root: Path, manifest: Path) -> Path:
    if manifest.resolve() != manifest:
        name = manifest.as_posix().removeprefix(f"{root.as_posix()}/")
        raise CheckError(f"{name} lies behind a link, where Ring 0 does not hold it")
    return manifest


def npm_license(data: dict[str, Any]) -> str | None:
    legacy = data.get("licenses") or []
    values = [data["license"]] if data.get("license") else []
    values += legacy if isinstance(legacy, list) else [legacy]
    names = [item.get("type") if isinstance(item, dict) else item for item in values]
    if not all(names):
        return None  # One of the licenses has no name, so nobody knows what it allows.
    return all_of(str(name) for name in names)


def npm_folders(modules: Path) -> Iterator[Path]:
    """Packages in a node_modules folder, and the packages that they carry inside."""
    if not modules.is_dir():
        return
    for candidate in sorted(modules.iterdir()):
        if candidate.name.startswith("."):
            continue
        inner = sorted(candidate.iterdir()) if candidate.name.startswith("@") else [candidate]
        for folder in inner:
            if folder.is_dir() and not folder.is_symlink():
                yield folder
                yield from npm_folders(folder / "node_modules")


def npm_lock(root: Path) -> dict[str, bool]:
    """`name@version` of each locked package, and whether it belongs to certain systems only."""
    text = (root / "pnpm-lock.yaml").read_text(encoding="utf-8")
    # pnpm 12 writes two documents: first its own programs, then the packages of the project.
    section = re.search(r"(?ms)^packages:\n(.*?)(?=^\S|\Z)", text.split("\n---\n")[-1])
    if not section:
        return {}
    blocks = re.split(r"(?m)^ {2}(?=\S)", section.group(1))[1:]
    return {
        block.partition(":\n")[0].strip("'\""): bool(re.search(r"(?m)^ +(?:os|cpu|libc):", block))
        for block in blocks
    }


def npm_packages(root: Path) -> list[Package]:
    if not (root / "package.json").is_file():
        return []
    store = root / "node_modules" / ".pnpm"
    if not store.is_dir():
        raise CheckError("node_modules is missing; run `scripts/setup.sh` first")
    found: set[Package] = set()
    for entry in sorted(store.iterdir()):
        for folder in npm_folders(entry / "node_modules"):
            path = folder / "package.json"
            data = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
            name, version = data.get("name") or folder.name, data.get("version") or "unknown"
            found.add(Package("npm", name, version, npm_license(data)))
    installed = {f"{item.name}@{item.version}" for item in found}
    lost = [name for name, bound in npm_lock(root).items() if not bound and name not in installed]
    if lost:
        raise CheckError(f"locked but not installed: {', '.join(lost)}; run `scripts/setup.sh`")
    return list(found)


def python_license(fields: Any) -> str | None:
    if fields.get("License-Expression"):
        return str(fields["License-Expression"])
    names: list[str] = []
    for line in fields.get_all("Classifier") or []:
        parts = [part.strip() for part in line.split("::")]
        if parts[0] != "License" or parts[1:] == ["OSI Approved"]:
            continue
        # An unknown name becomes a reference that no list allows.
        unknown = "LicenseRef-" + re.sub(r"[^A-Za-z0-9.]+", "-", parts[-1]).strip("-")
        names.append(PYTHON_CLASSIFIERS.get(parts[-1], unknown))
    short = str(fields.get("License") or "").strip()
    # A long text is the license itself. Without a classifier a person has to read it.
    if short and len(short) < 60 and "\n" not in short:
        names.append(SPELLINGS.get(short.lower(), short))
    return all_of(names)


def plain(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def python_lock(root: Path) -> dict[str, bool]:
    """`name@version` of each locked package, and whether only some systems or extras need it."""
    path = root / "uv.lock"
    if not path.is_file():
        return {}
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    entries = {item["name"]: item for item in data.get("package", [])}
    needed: set[str] = set()
    waiting = [OWN_PYTHON]
    while waiting:
        name = waiting.pop()
        if name in needed or name not in entries:
            continue
        needed.add(name)
        entry = entries[name]
        groups = [entry.get("dependencies", []), *entry.get("dev-dependencies", {}).values()]
        waiting += [item["name"] for group in groups for item in group if "marker" not in item]
    return {
        f"{name}@{entry.get('version', 'unknown')}": name not in needed
        for name, entry in entries.items()
        if name != OWN_PYTHON
    }


def python_packages(root: Path) -> list[Package]:
    if not (root / "pyproject.toml").is_file():
        return []
    site = sorted((root / ".venv" / "lib").glob("python*/site-packages"))
    installed = list(metadata.distributions(path=[str(path) for path in site]))
    if not installed:
        raise CheckError("the Python environment is missing or empty; run `scripts/setup.sh`")
    found = {
        Package("python", item.metadata["Name"], item.version, python_license(item.metadata))
        for item in installed
        if plain(item.metadata["Name"]) != OWN_PYTHON
    }
    here = {f"{plain(item.name)}@{item.version}" for item in found}
    lost = [name for name, bound in python_lock(root).items() if not bound and name not in here]
    if lost:
        raise CheckError(f"locked but not installed: {', '.join(lost)}; run `scripts/setup.sh`")
    return list(found)


def not_installed_here(root: Path) -> list[str]:
    """Locked packages for other systems or for extras. Their license could not be read here."""
    found: list[str] = []
    if (root / "package.json").is_file():
        here = {f"{item.name}@{item.version}" for item in npm_packages(root)}
        found += [f"npm:{name}" for name in npm_lock(root) if name not in here]
    if (root / "pyproject.toml").is_file():
        here = {f"{plain(item.name)}@{item.version}" for item in python_packages(root)}
        found += [f"python:{name}" for name in python_lock(root) if name not in here]
    return sorted(found)
