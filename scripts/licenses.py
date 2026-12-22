#!/usr/bin/env python3
"""License gate and reuse manifest (plan §3.2).

Checks that every dependency and every reused file has an allowed license, that every reused file
is recorded in reuse/MANIFEST.toml, and that THIRD_PARTY_NOTICES.md matches the manifest.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tomllib
from collections.abc import Iterable
from dataclasses import dataclass
from importlib import metadata
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness_dev.repo import (
    DEFAULT_ROOT,
    CheckError,
    read_text,
    tracked_and_new_files,
)
from harness_dev.spdx import SpdxError, is_allowed

NOTICES = "THIRD_PARTY_NOTICES.md"
MANIFEST = "reuse/MANIFEST.toml"
METHODS = {"copied", "changed", "ported"}
OWN_LICENSE_LINE = "The project contributors"
FOREIGN_NOTICE = re.compile(
    r"(?im)^\W{0,8}(?:copyright\s+(?:\(c\)|©)?\s*\d{4}|spdx-filecopyrighttext:|"
    r"(?:adapted|ported|copied|derived|taken|vendored)\s+from\s+\S+)"
)
# Files whose job is to talk about notices or to hold their text.
NOTICE_EXEMPT = (
    "LICENSE",
    NOTICES,
    "reuse/",
    "docs/",
    "scripts/licenses.py",
    "scripts/tests/",
    "policy/",
)
PYTHON_CLASSIFIERS = {
    "License :: OSI Approved :: MIT License": "MIT",
    "License :: OSI Approved :: BSD License": "BSD-3-Clause",
    "License :: OSI Approved :: Apache Software License": "Apache-2.0",
    "License :: OSI Approved :: ISC License (ISCL)": "ISC",
    "License :: OSI Approved :: Python Software Foundation License": "PSF-2.0",
    "License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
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


@dataclass(frozen=True)
class LicensePolicy:
    copied: frozenset[str]
    dependency: frozenset[str]
    clarified: dict[tuple[str, str, str], str]

    @staticmethod
    def load(path: Path) -> LicensePolicy:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
        clarified: dict[tuple[str, str, str], str] = {}
        for entry in data.get("clarify", []):
            if not str(entry.get("evidence", "")).strip():
                raise CheckError(f"{path}: [[clarify]] {entry.get('name')} has no evidence")
            clarified[(entry["ecosystem"], entry["name"], entry["version"])] = entry["license"]
        return LicensePolicy(
            frozenset(data["copied"]["allow"]), frozenset(data["dependency"]["allow"]), clarified
        )


def run_json(command: list[str], root: Path) -> Any:
    result = subprocess.run(command, cwd=root, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise CheckError(f"{command[0]} failed: {result.stderr.strip()[-600:]}")
    return json.loads(result.stdout)


def cargo_packages(root: Path) -> list[Package]:
    if not (root / "Cargo.toml").is_file():
        return []
    command = ["cargo", "metadata", "--format-version", "1", "--locked", "--offline"]
    found: list[Package] = []
    manifests = [root / "Cargo.toml", root / "apps" / "desktop" / "Cargo.toml"]
    for manifest in manifests:
        if not manifest.is_file():
            continue
        data = run_json([*command, "--manifest-path", str(manifest)], root)
        members = set(data["workspace_members"])
        found.extend(
            Package("cargo", item["name"], item["version"], item.get("license"))
            for item in data["packages"]
            if item["id"] not in members and item.get("source")
        )
    return found


def npm_license(data: dict[str, Any]) -> str | None:
    value = data.get("license")
    if isinstance(value, str):
        return value
    if isinstance(value, dict) and isinstance(value.get("type"), str):
        return str(value["type"])
    legacy = data.get("licenses")
    if isinstance(legacy, list) and legacy:
        names = [str(item.get("type")) for item in legacy if isinstance(item, dict)]
        return " OR ".join(names) if names else None
    return None


def npm_packages(root: Path) -> list[Package]:
    store = root / "node_modules" / ".pnpm"
    if not (root / "package.json").is_file():
        return []
    if not store.is_dir():
        raise CheckError("node_modules is missing; run `pnpm install` first")
    found: dict[tuple[str, str], Package] = {}
    for entry in sorted(store.iterdir()):
        modules = entry / "node_modules"
        if not modules.is_dir():
            continue
        for candidate in modules.iterdir():
            folders = list(candidate.iterdir()) if candidate.name.startswith("@") else [candidate]
            for folder in folders:
                manifest = folder / "package.json"
                if folder.is_symlink() or not manifest.is_file():
                    continue
                data = json.loads(manifest.read_text(encoding="utf-8"))
                if "name" in data and "version" in data:
                    key = (data["name"], data["version"])
                    found[key] = Package("npm", *key, npm_license(data))
    return list(found.values())


def python_packages(root: Path) -> list[Package]:
    site = sorted((root / ".venv" / "lib").glob("python*/site-packages"))
    if not (root / "pyproject.toml").is_file():
        return []
    if not site:
        raise CheckError("the Python environment is missing; run `uv sync` first")
    found: list[Package] = []
    for item in metadata.distributions(path=[str(path) for path in site]):
        name = item.metadata["Name"]
        if name == "harness-python":
            continue
        expression = item.metadata.get("License-Expression")
        if not expression:
            classifiers = item.metadata.get_all("Classifier") or []
            known = [PYTHON_CLASSIFIERS[line] for line in classifiers if line in PYTHON_CLASSIFIERS]
            short = (item.metadata.get("License") or "").strip()
            expression = " AND ".join(known) or (short if len(short) < 60 else "")
        found.append(Package("python", name, item.version, expression or None))
    return found


def check_packages(packages: Iterable[Package], policy: LicensePolicy) -> list[str]:
    problems: list[str] = []
    for package in sorted(packages, key=lambda item: item.label):
        key = (package.ecosystem, package.name, package.version)
        expression = policy.clarified.get(key, package.license)
        if not expression:
            problems.append(f"{package.label}: no license information")
            continue
        try:
            allowed = is_allowed(expression, policy.dependency)
        except SpdxError as error:
            problems.append(f"{package.label}: unclear license: {error}")
            continue
        if not allowed:
            problems.append(f"{package.label}: license {expression!r} is not allowed")
    return problems


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_manifest(root: Path) -> dict[str, Any]:
    return tomllib.loads((root / MANIFEST).read_text(encoding="utf-8"))


def check_manifest(root: Path, names: list[str], policy: LicensePolicy) -> list[str]:
    data = load_manifest(root)
    sources: dict[str, Any] = data.get("sources", {})
    problems: list[str] = []
    for name, source in sources.items():
        for key in ("repository", "commit", "license", "license_file"):
            if not source.get(key):
                problems.append(f"{MANIFEST}: source {name} has no {key}")
        if source.get("license") and not is_allowed(source["license"], policy.copied):
            problems.append(f"{MANIFEST}: license of {name} does not allow copying")
        if source.get("license_file") and not (root / source["license_file"]).is_file():
            problems.append(f"{MANIFEST}: {source['license_file']} does not exist")
    listed: set[str] = set()
    for entry in data.get("file", []):
        path = str(entry.get("path", ""))
        for key in ("source", "original", "path", "method", "sha256", "changes"):
            if not str(entry.get(key, "")).strip():
                problems.append(f"{MANIFEST}: entry {path or '?'} has no {key}")
        if entry.get("source") not in sources:
            problems.append(f"{MANIFEST}: {path} names the unknown source {entry.get('source')!r}")
        if entry.get("method") not in METHODS:
            problems.append(f"{MANIFEST}: {path} has the unknown method {entry.get('method')!r}")
        if path in listed:
            problems.append(f"{MANIFEST}: {path} is listed twice")
        listed.add(path)
        if not (root / path).is_file():
            problems.append(f"{MANIFEST}: {path} does not exist")
        elif digest(root / path) != entry.get("sha256"):
            problems.append(f"{MANIFEST}: {path} changed; record it with `licenses.py --refresh`")
    for name in names:
        if name in listed:
            continue
        if name.startswith("vendor/"):
            problems.append(f"{name}: reused file without an entry in {MANIFEST}")
        elif not name.startswith(NOTICE_EXEMPT) and carries_foreign_notice(root / name):
            problems.append(f"{name}: carries another project's notice but has no manifest entry")
    return problems


def carries_foreign_notice(path: Path) -> bool:
    if path.is_symlink():
        return False
    text = read_text(path)
    if text is None:
        return False
    head = "\n".join(text.splitlines()[:60])
    return any(OWN_LICENSE_LINE not in line for line in matched_lines(head))


def matched_lines(text: str) -> list[str]:
    return [line for line in text.splitlines() if FOREIGN_NOTICE.search(line)]


def render_notices(root: Path) -> str:
    data = load_manifest(root)
    lines = [
        "# Third-Party Notices",
        "",
        "Generated from `reuse/MANIFEST.toml` by `scripts/licenses.py --write-notices`.",
        "",
        "This file covers code that was copied, changed or ported into this repository. Unmodified",
        "dependencies keep their own license files in their packages.",
        "",
    ]
    files = data.get("file", [])
    for name, source in sorted(data.get("sources", {}).items()):
        used = sorted((item for item in files if item["source"] == name), key=lambda i: i["path"])
        if not used:
            continue
        lines += [
            f"## {name}",
            "",
            f"- Source: {source['repository']}",
            f"- Commit: `{source['commit']}`",
            f"- License: {source['license']}",
            "",
            "| Our file | Original file | Use | Changes |",
            "|---|---|---|---|",
        ]
        lines += [
            f"| `{item['path']}` | `{item['original']}` | {item['method']} | {item['changes']} |"
            for item in used
        ]
        text = (root / source["license_file"]).read_text(encoding="utf-8").strip()
        lines += ["", "```text", text, "```", ""]
    if not files:
        lines += ["No file has been reused yet.", ""]
    return "\n".join(lines)


def refresh_digests(root: Path) -> int:
    path = root / MANIFEST
    text = path.read_text(encoding="utf-8")
    changed = 0
    for entry in tomllib.loads(text).get("file", []):
        target = root / entry["path"]
        if target.is_file() and digest(target) != entry["sha256"]:
            block = text.index(f'path = "{entry["path"]}"\n')
            start = text.index('sha256 = "', block) + len('sha256 = "')
            end = text.index('"', start)
            text = text[:start] + digest(target) + text[end:]
            changed += 1
    path.write_text(text, encoding="utf-8")
    return changed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--only", choices=["packages", "manifest"], help="run one half of the gate")
    parser.add_argument("--write-notices", action="store_true")
    parser.add_argument("--refresh", action="store_true", help="update digests after an edit")
    options = parser.parse_args(argv)
    root = options.root.resolve()
    os.environ.setdefault("CARGO_NET_OFFLINE", "true")
    try:
        if options.refresh:
            print(f"licenses: {refresh_digests(root)} digest(s) updated", file=sys.stderr)
        if options.write_notices:
            (root / NOTICES).write_text(render_notices(root), encoding="utf-8")
        policy = LicensePolicy.load(root / "policy" / "licenses.toml")
        problems: list[str] = []
        packages: list[Package] = []
        if options.only != "manifest":
            packages = [*cargo_packages(root), *npm_packages(root), *python_packages(root)]
            problems += check_packages(packages, policy)
        if options.only != "packages":
            problems += check_manifest(root, tracked_and_new_files(root), policy)
            current = root / NOTICES
            if not current.is_file() or current.read_text(encoding="utf-8") != render_notices(root):
                problems.append(
                    f"{NOTICES}: out of date; run `scripts/licenses.py --write-notices`"
                )
    except (CheckError, SpdxError, OSError, KeyError, ValueError) as error:
        print(f"licenses: could not run: {type(error).__name__}: {error}", file=sys.stderr)
        return 2
    for problem in problems:
        print(problem)
    print(f"licenses: {len(problems)} problem(s), {len(packages)} package(s)", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
