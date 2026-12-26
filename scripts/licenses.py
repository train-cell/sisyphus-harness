#!/usr/bin/env python3.12
"""License gate and reuse manifest (plan §3.2).

Checks that every dependency and every reused file has an allowed license, that every reused file
is recorded in reuse/MANIFEST.toml, and that THIRD_PARTY_NOTICES.md matches the manifest.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import sys
import tomllib
from collections.abc import Iterable
from dataclasses import dataclass
from fnmatch import fnmatchcase
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness_dev.crate_sources import changed_crates
from harness_dev.package_ages import packages_too_young
from harness_dev.packages import (
    Package,
    cargo_packages,
    not_installed_here,
    npm_packages,
    python_packages,
)
from harness_dev.repo import DEFAULT_ROOT, CheckError, read_text, tracked_and_new_files
from harness_dev.spdx import SpdxError, is_allowed

NOTICES = "THIRD_PARTY_NOTICES.md"
MANIFEST = "reuse/MANIFEST.toml"
METHODS = {"copied", "changed", "ported"}
REUSED_FOLDER = re.compile(r"(?i)(?:^|/)(?:vendor(?:ed)?|third[_-]?party)/")
OWN_NOTICE = re.compile(r"The project contributors|(?i:licen[cs]ed under (?:the )?MIT\b)")
FOREIGN_NOTICE = re.compile(
    r"(?i:copyright\s*(?:\(c\)|©|:|\d{4}))|(?:©|\([cC]\))\s*\d{4}|"
    r"^\W*[Cc]opyright\s+[A-Z][a-z]+\s+[A-Z]|(?i:SPDX-FileCopyrightText:)|"
    r"(?i:SPDX-License-Identifier:)\s*(?!MIT\s*(?:\W*$))\S|(?i:licen[cs]ed under )|"
    r"(?i:general public licen[cs]e|all rights reserved)"
)
TAKEN_FROM = r"(?i)\b(?:adapted|ported|copied|derived|taken|vendored|borrowed)\s+from\s+(?:the\s+)?"
SAYS_CHANGED = r"(?i)\b(?:adapted|ported|changed|modified)\b.*\bfrom\b.*\b"
# Files whose job is to talk about notices or to hold their text.
NOTICE_EXEMPT = (
    "LICENSE",
    NOTICES,
    "reuse/",
    "docs/",
    "policy/licenses.toml",
    "scripts/licenses.py",
    "scripts/tests/test_licenses.py",
)
FONTS = {".ttf", ".otf", ".woff", ".woff2", ".eot"}
MODEL_WEIGHTS = {
    ".gguf", ".ggml", ".safetensors", ".onnx", ".pt", ".pth", ".ckpt", ".tflite", ".mlmodel",
}  # fmt: skip
# Text formats among the assets. Every binary file is an asset too, whatever its name.
ASSETS = FONTS | {".svg", ".csv", ".tsv"}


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


def check_sources(root: Path, sources: dict[str, Any], policy: LicensePolicy) -> list[str]:
    problems: list[str] = []
    for name, source in sources.items():
        for key in ("repository", "license", "license_file"):
            if not source.get(key):
                problems.append(f"source {name} has no {key}")
        commit, version = source.get("commit"), source.get("version")
        if not commit and not version:
            problems.append(f"source {name} has no commit and no version")
        if commit and not re.fullmatch(r"[0-9a-f]{40}", str(commit)):
            problems.append(f"commit of {name} is not a full commit hash")
        license_name = source.get("license")
        if license_name and not is_allowed(license_name, policy.copied):
            problems.append(f"license of {name} does not allow copying")
        if license_name == "Apache-2.0" and not source.get("notice_file"):
            problems.append(f'source {name} has no notice_file (write "none" if it has no NOTICE)')
        for key in ("license_file", "notice_file"):
            path = source.get(key)
            if path and path != "none" and not (root / path).is_file():
                problems.append(f"{path} does not exist")
    return problems


def check_entry(root: Path, entry: dict[str, Any], sources: dict[str, Any]) -> list[str]:
    path = str(entry.get("path", ""))
    problems = [
        f"entry {path or '?'} has no {key}"
        for key in ("source", "original", "path", "method", "sha256", "changes")
        if not str(entry.get(key, "")).strip()
    ]
    source = entry.get("source")
    if source not in sources:
        problems.append(f"{path} names the unknown source {source!r}")
    if entry.get("method") not in METHODS:
        problems.append(f"{path} has the unknown method {entry.get('method')!r}")
    if digest(root / path) != entry.get("sha256"):
        problems.append(f"{path} changed; record it with `licenses.py --refresh`")
    is_apache = "Apache" in str(sources.get(str(source), {}).get("license"))
    if is_apache and entry.get("method") != "copied":
        # Section 4 (b) of Apache-2.0: a changed file says so itself.
        head = "\n".join((read_text(root / path) or "").splitlines()[:40])
        if not re.search(SAYS_CHANGED + re.escape(str(source)), head):
            problems.append(f"{path} must say in its first lines that it was changed from {source}")
    return problems


def is_asset(root: Path, name: str) -> bool:
    if Path(name).suffix.lower() in ASSETS:
        return True
    return not (root / name).is_symlink() and read_text(root / name) is None


def check_assets(
    root: Path, names: list[str], entries: list[dict[str, Any]], policy: LicensePolicy
) -> list[str]:
    """Fonts, icons, pictures, sound and data: where they come from and what allows their use."""
    problems: list[str] = []
    for entry in entries:
        pattern = str(entry.get("path", ""))
        missing = [key for key in ("path", "origin", "license") if not entry.get(key)]
        problems += [f"{MANIFEST}: asset {pattern or '?'} has no {key}" for key in missing]
        used = [name for name in names if fnmatchcase(name, pattern)]
        if not used:
            problems.append(f"{MANIFEST}: asset {pattern} matches no file")
        # MPL-2.0 is for libraries and OFL-1.1 for fonts.
        allowed = policy.dependency - {"MPL-2.0"}
        if any(Path(name).suffix.lower() not in FONTS for name in used):
            allowed -= {"OFL-1.1"}
        if entry.get("license") and not is_allowed(entry["license"], allowed):
            problems.append(f"{MANIFEST}: asset {pattern}: {entry['license']} is not allowed")
    listed = [str(entry.get("path", "")) for entry in entries]
    for name in names:
        if Path(name).suffix.lower() in MODEL_WEIGHTS:
            problems.append(f"{name}: model weights stay out of the repository")
        elif is_asset(root, name) and not any(fnmatchcase(name, item) for item in listed):
            problems.append(f"{name}: has no [[asset]] entry in {MANIFEST}")
    return problems


def check_manifest(root: Path, names: list[str], policy: LicensePolicy) -> list[str]:
    data = load_manifest(root)
    sources: dict[str, Any] = data.get("sources", {})
    problems = check_sources(root, sources, policy)
    listed: set[str] = set()
    for entry in data.get("file", []):
        path = str(entry.get("path", ""))
        if path in listed:
            problems.append(f"{path} is listed twice")
        listed.add(path)
        if path in names:
            problems += check_entry(root, entry, sources)
        else:
            problems.append(f"{path or 'an entry'} is not a file of this repository")
    problems = [f"{MANIFEST}: {text}" for text in problems]
    others = [name for name in names if name not in listed]
    taken = re.compile(TAKEN_FROM + rf"(?:https?://|git(?:hub|lab)\.com/|{names_of(sources)})")
    for name in others:
        if REUSED_FOLDER.search(name):
            problems.append(f"{name}: reused file without an entry in {MANIFEST}")
        elif not name.startswith(NOTICE_EXEMPT) and carries_foreign_notice(root / name, taken):
            problems.append(f"{name}: carries another project's notice but has no manifest entry")
    own = [name for name in others if not REUSED_FOLDER.search(name)]
    return problems + check_assets(root, own, data.get("asset", []), policy)


def names_of(sources: dict[str, Any]) -> str:
    return "|".join(rf"{re.escape(name)}\b" for name in sources) or r"(?!)"


def carries_foreign_notice(path: Path, taken: re.Pattern[str]) -> bool:
    text = None if path.is_symlink() else read_text(path)
    return any(
        (FOREIGN_NOTICE.search(line) and not OWN_NOTICE.search(line)) or taken.search(line)
        for line in (text or "").splitlines()
    )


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
            *(f"- {k.title()}: `{source[k]}`" for k in ("commit", "version") if source.get(k)),
            f"- License: {source['license']}",
            "",
            "| Our file | Original file | Use | Changes |",
            "|---|---|---|---|",
        ]
        lines += [
            f"| `{item['path']}` | `{item['original']}` | {item['method']} | {item['changes']} |"
            for item in used
        ]
        for key in ("license_file", "notice_file"):
            if source.get(key, "none") != "none":
                text = (root / source[key]).read_text(encoding="utf-8").strip()
                lines += ["", "```text", text, "```"]
        lines.append("")
    if not files:
        lines += ["No file has been reused yet.", ""]
    assets = sorted(data.get("asset", []), key=lambda item: str(item["path"]))
    if assets:
        lines += ["## Assets", "", "| Files | Origin | License |", "|---|---|---|"]
        lines += [f"| `{i['path']}` | {i['origin']} | {i['license']} |" for i in assets] + [""]
    return "\n".join(lines)


def check_notices(root: Path, write: bool, manifest_is_wrong: bool) -> list[str]:
    try:
        wanted = render_notices(root)
    except (KeyError, OSError):
        if manifest_is_wrong:
            return []  # Its problems are in the list already.
        raise
    target = root / NOTICES
    if write:
        target.write_text(wanted, encoding="utf-8")
    if target.is_file() and target.read_text(encoding="utf-8") == wanted:
        return []
    return [f"{NOTICES}: out of date; run `scripts/licenses.py --write-notices`"]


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
        policy = LicensePolicy.load(root / "policy" / "licenses.toml")
        problems: list[str] = []
        packages: list[Package] = []
        if options.only != "manifest":
            packages = [*cargo_packages(root), *npm_packages(root), *python_packages(root)]
            problems += check_packages(packages, policy)
            problems += packages_too_young(root)
            problems += changed_crates(root)
            absent = not_installed_here(root)
            print(
                f"licenses: {len(absent)} locked package(s) for other systems are not installed "
                f"here, so their license was not read: {', '.join(absent)}",
                file=sys.stderr,
            )
        if options.only != "packages":
            problems += check_manifest(root, tracked_and_new_files(root), policy)
            problems += check_notices(root, options.write_notices, bool(problems))
    except (CheckError, SpdxError, OSError, KeyError, ValueError) as error:
        print(f"licenses: could not run: {type(error).__name__}: {error}", file=sys.stderr)
        return 2
    for problem in problems:
        print(problem)
    print(f"licenses: {len(problems)} problem(s), {len(packages)} package(s)", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
