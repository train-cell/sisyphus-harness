"""The release build: archive, checksums, SBOM, provenance, notices and the Homebrew formula.

    python3.12 release.py --out FOLDER [--version V]                builds all of it, in one command
    python3.12 release.py --out FOLDER --parts PARTS [--version V]  packs what `parts.py` has built

Built from a git checkout, offline, by the lock files. Everything it writes is local: nothing is
signed, uploaded or published (plan section 16.6). `sign.py` says what comes between the two halves.
"""

from __future__ import annotations

import argparse
import datetime
import gzip
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import time
import tomllib
from dataclasses import dataclass
from importlib.metadata import Distribution
from pathlib import Path
from typing import Any

from archive import sha256_of
from contents import (
    PACKAGING,
    ROOT,
    Member,
    Refused,
    commit_of,
    is_package,
    manifest,
    plan,
    runtime_distributions,
)
from parts import Parts, check_names_nobody, make, whole
from sbom import build_sbom, key_of

from crates import linked

# What a person needs beside the archive: the two commands and every module that they load.
KIT = (
    "installer.py",
    "lifecycle.py",
    "archive.py",
    "contents.py",
    "copies.py",
    "durable.py",
    "home.py",
    "journal.py",
    "needs.py",
    "place.py",
    "manifest.toml",
)


def write_archive(members: list[Member], out: Path, epoch: int) -> str:
    """A tar.gz whose bytes depend only on the members: sorted names, fixed times and owners.
    Each file is streamed from its source into the archive; none is held whole in memory."""
    temporary = out.with_name(out.name + ".partial")
    with (
        temporary.open("wb") as handle,
        gzip.GzipFile(filename="", mode="wb", fileobj=handle, mtime=0, compresslevel=6) as packed,
        tarfile.open(fileobj=packed, mode="w", format=tarfile.PAX_FORMAT) as tar,
    ):
        for member in sorted(members, key=lambda item: item.arcname):
            info = tarfile.TarInfo(member.arcname)
            info.size = member.size()
            info.mtime = epoch
            info.mode = 0o755 if member.executable else 0o644
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            if member.data is not None:
                tar.addfile(info, io.BytesIO(member.data))
            else:
                with member.source.open("rb") as source:  # type: ignore[union-attr]
                    tar.addfile(info, source)
    temporary.replace(out)
    return sha256_of(out)


def _commit_time(root: Path) -> int:
    done = subprocess.run(
        ["git", "-C", str(root), "log", "-1", "--format=%ct"],
        capture_output=True,
        text=True,
        check=False,
    )
    if done.returncode != 0 or not done.stdout.strip().isdigit():
        raise Refused(
            "ERR_NO_COMMIT",
            "the release is built from a git checkout: its times come from the commit",
        )
    return int(done.stdout.strip())


def _brand(root: Path) -> dict[str, Any]:
    with (root / "brand.toml").open("rb") as handle:
        return dict(tomllib.load(handle))


def _class_name(name: str) -> str:
    return "".join(part.capitalize() for part in re.split(r"[^A-Za-z0-9]+", name) if part)


def _iso(epoch: int) -> str:
    return datetime.datetime.fromtimestamp(epoch, datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def render_formula(root: Path, archive: Path, digest: str, version: str) -> str:
    brand = _brand(root)
    homebrew = manifest()["homebrew"]
    command = str(brand["command"])
    template = (PACKAGING / "homebrew" / "formula.rb.tmpl").read_text(encoding="utf-8")
    values = {
        "CLASS": _class_name(str(brand["name"])),
        "DESC": str(brand["tagline"]).replace('"', "'"),
        "HOMEPAGE": homebrew["homepage"],
        "URL": f"{homebrew['download_base']}/{archive.name}",
        "VERSION": version,
        "SHA256": digest,
        "LICENSE": homebrew["license"],
        "COMMAND": command,
    }
    for key, value in values.items():
        template = template.replace(f"@{key}@", value)
    return template


def build(root: Path, parts: Parts, out: Path, *, version: str | None = None) -> dict[str, Path]:
    """Writes every file of one release into `out`. Returns the paths by their role."""
    release = manifest()["release"]
    version = version or str(release["version"])
    epoch = _commit_time(root)
    inside = shipped(root, parts)
    own = sorted(crate.name for crate in linked(root) if crate.name.startswith("harness-"))
    document = build_sbom(root, version, _iso(epoch), {item.key for item in inside})
    texts = {
        "NOTICES.txt": _notices(inside, own, reuse_sources(root)),
        "sbom.cdx.json": json.dumps(document, indent=2, sort_keys=True) + "\n",
    }
    extra = () if parts.code is None else (("bin/harness-code", parts.code),)
    members = plan(
        root,
        parts.kernel,
        extra=extra,
        version=version,
        modules=parts.modules,
        page=parts.page,
        library=parts.library,
        texts=texts,
    )
    # The two programs are looked at where they are built, by `parts.whole`.
    programs = {parts.kernel, parts.code}
    check_names_nobody([m for m in members if m.source not in programs], root, os.environ)
    out.mkdir(parents=True, exist_ok=True)
    archive = out / f"{_brand(root)['command']}-{version}-{release['platform']}.tar.gz"
    digest = write_archive(members, archive, epoch)
    beside = [out / name for name in (*KIT, *texts)]
    for path in beside:
        if path.name in texts:
            path.write_text(texts[path.name], encoding="utf-8")
        else:
            shutil.copy2(PACKAGING / path.name, path)
    sums = out / "SHA256SUMS"
    lines = [f"{digest}  {archive.name}"]
    lines += [f"{sha256_of(path)}  {path.name}" for path in beside]
    sums.write_text("\n".join(lines) + "\n", encoding="utf-8")
    provenance = out / "provenance.intoto.json"
    provenance.write_text(
        json.dumps(_provenance(root, archive, digest, epoch, version), indent=2) + "\n",
        encoding="utf-8",
    )
    formula_folder = out / "homebrew"
    formula_folder.mkdir(exist_ok=True)
    formula = formula_folder / f"{_brand(root)['command']}.rb"
    formula.write_text(render_formula(root, archive, digest, version), encoding="utf-8")
    return {
        "archive": archive,
        "sums": sums,
        "sbom": out / "sbom.cdx.json",
        "provenance": provenance,
        "notices": out / "NOTICES.txt",
        "formula": formula,
        **{name: out / name for name in KIT},
    }


def _provenance(root: Path, archive: Path, digest: str, epoch: int, version: str) -> dict[str, Any]:
    return {
        "_type": "https://in-toto.io/Statement/v1",
        "subject": [{"name": archive.name, "digest": {"sha256": digest}}],
        "predicateType": "https://slsa.dev/provenance/v1",
        "note": "local, not signed",
        "predicate": {
            "buildDefinition": {
                "buildType": "local release script (packaging/release.py)",
                "externalParameters": {"version": version, "profile": "release --locked --offline"},
                "internalParameters": {"source_date_epoch": epoch},
                "resolvedDependencies": [
                    {"uri": "local checkout", "digest": {"gitCommit": commit_of(root)}}
                ],
            },
            "runDetails": {
                "builder": {"id": "local, not signed"},
                "metadata": {"invocationId": "local", "finishedOn": _iso(int(time.time()))},
            },
        },
    }


@dataclass(frozen=True)
class Shipped:
    """A library that is inside the archive, with the texts of its licence files."""

    ecosystem: str
    name: str
    version: str
    licence: str
    texts: tuple[tuple[str, str], ...]

    @property
    def key(self) -> tuple[str, str, str]:
        return key_of(self.ecosystem, self.name, self.version)


def reuse_sources(root: Path) -> list[tuple[str, str, tuple[tuple[str, str], ...]]]:
    """The projects whose code the vendored files were copied or changed from, with the texts of
    their licences (reuse/MANIFEST.toml). Only the sources cited by a file under vendor/ count."""
    with (root / "reuse" / "MANIFEST.toml").open("rb") as handle:
        manifest_data = tomllib.load(handle)
    cited = sorted(
        {
            item["source"]
            for item in manifest_data.get("file", [])
            if str(item.get("path", "")).startswith("vendor/")
        }
    )
    found = []
    for name in cited:
        source = manifest_data["sources"][name]
        texts = [
            (
                Path(source["license_file"]).name,
                (root / source["license_file"]).read_text(encoding="utf-8"),
            )
        ]
        if "notice_file" in source:
            texts.append(
                (
                    Path(source["notice_file"]).name,
                    (root / source["notice_file"]).read_text(encoding="utf-8"),
                )
            )
        found.append((name, str(source["license"]), tuple(texts)))
    return found


def shipped(root: Path, parts: Parts) -> list[Shipped]:
    """The libraries inside the archive: the Rust crates of the programs, the Python ones, the
    production ones, and those that the build has put into the page of the Studio."""
    found: list[Shipped] = []
    for crate in linked(root):
        if not crate.name.startswith("harness-"):
            found.append(Shipped("cargo", crate.name, crate.version, crate.licence, crate.texts))
    for name, version, folder in runtime_distributions(root):
        dist = Distribution.at(folder)
        texts = []
        for file in sorted([*folder.glob("LICENSE*"), *(folder / "licenses").glob("*")]):
            texts.append((file.name, file.read_text(encoding="utf-8")))
        licence = dist.metadata["License-Expression"] or dist.metadata["License"] or ""
        found.append(Shipped("python", name, version, licence or "NOASSERTION", tuple(texts)))
    npm = {
        item.key: item
        for folder in (parts.modules, parts.page_modules)
        if folder is not None
        for item in npm_packages(folder)
    }
    found.extend(npm.values())
    return sorted(found, key=lambda item: (item.ecosystem, item.name.lower(), item.version))


def npm_packages(modules: Path) -> list[Shipped]:
    """The packages of a production folder, also those that lie below another package because that
    one needs another version. A package.json deeper in a package only marks a folder as ESM or
    CommonJS, so it is not one. The packages of this project are links here, and no third party."""
    base = modules / "node_modules"
    found: list[Shipped] = []
    for card in sorted(base.glob("**/package.json")):
        if not is_package(card.parent.relative_to(base).parts):
            continue
        meta = json.loads(card.read_text(encoding="utf-8"))
        texts = [
            (path.name, path.read_text(encoding="utf-8"))
            for path in sorted(card.parent.iterdir())
            if path.is_file() and path.name.upper().startswith(("LICENSE", "LICENCE", "NOTICE"))
        ]
        licence = meta.get("license", "NOASSERTION")
        found.append(
            Shipped(
                "npm",
                str(meta["name"]),
                str(meta.get("version", "")),
                str(licence),
                tuple(texts),
            )
        )
    return found


def _notices(found: list[Shipped], own: list[str], sources: list[tuple[str, str, Any]]) -> str:
    lines = [
        "Third-party libraries inside this release, with the text of their licence files.",
        "The components that are only for building are in sbom.cdx.json (harness:in-archive).",
        "A missing licence file is written as such, never guessed.",
        "",
    ]
    for item in found:
        lines.append(f"== {item.ecosystem}:{item.name}@{item.version}  licence: {item.licence}")
        if not item.texts:
            lines.append("(no licence file in the package)")
        for filename, text in item.texts:
            lines += [f"-- {filename}", text.rstrip("\n")]
        lines.append("")
    lines.append(f"## own crates of the program: {', '.join(own)}")
    lines.append("(the program's own code, under the licence of the project: not third-party)")
    lines.append("")
    for name, licence, texts in sources:
        lines.append(f"## vendored source {name} ({licence})")
        for filename, text in texts:
            lines += [f"-- {filename}", text.rstrip("\n")]
        lines.append("")
    return "\n".join(lines) + "\n"


def arguments() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="release.py")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--parts", type=Path, help="the folder that parts.py has built")
    parser.add_argument("--version")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = arguments().parse_args(argv)
    try:
        folder = args.parts or args.out / "parts"
        if args.parts is None:
            make(args.root, folder)
        done = build(args.root, whole(folder), args.out, version=args.version)
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 2
    for role, path in done.items():
        print(f"{role}: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
