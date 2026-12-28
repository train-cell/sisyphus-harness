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
from desktop import build_app, image_of, render_cask
from notices import Shipped, text_of
from parts import Parts, check_names_nobody, make, whole
from sbom import build_sbom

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
GUIDE = Path("docs/guides/INSTALL.md")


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


def check_committed(root: Path) -> None:
    """The archive and its provenance name one commit, so everything that is packed has to be in it:
    a changed file would be named wrongly, and a new one is perhaps for nobody."""
    options = ["--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching"]
    done = subprocess.run(
        ["git", "-C", str(root), "status", *options], capture_output=True, text=True, check=False
    )
    if done.returncode != 0:
        raise Refused("ERR_NO_COMMIT", f"{root} is no git checkout: {done.stderr.strip()[-200:]}")
    entries = [(entry[:2], entry[3:]) for entry in done.stdout.split("\0") if entry]
    found = [name for state, name in entries if state != "!!" or _is_in_a_tree(name)]
    if found:
        more = f" and {len(found) - 5} more" if len(found) > 5 else ""
        named = f"{', '.join(found[:5])}{more}"
        raise Refused(
            "ERR_NOT_COMMITTED", f"no commit has this: {named}. Commit it, or take it away"
        )


def _is_in_a_tree(name: str) -> bool:
    """Whether a file that git ignores lies in a folder that is packed whole. A cache does not go
    along, but a private `.env.local` beside the sources would."""
    contents = manifest()["contents"]
    parts = name.rstrip("/").split("/")
    if any(part in contents["skip_caches"] for part in parts):
        return False
    is_deep = len(parts) > 2
    is_source = is_deep and parts[0] == "packages" and parts[2] in contents["package_folders"]
    is_python = is_deep and parts[0] == "python" and parts[1].startswith(contents["python_prefix"])
    return is_source or is_python or any(name.startswith(f"{it}/") for it in contents["trees"])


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
    app = None if parts.desktop is None else image_of(root, parts.desktop, version)
    epoch = _commit_time(root)
    inside = shipped(root, parts)
    own = sorted(crate.name for crate in linked(root) if crate.name.startswith("harness-"))
    document = build_sbom(root, version, _iso(epoch), {item.key for item in inside})
    texts = {
        "NOTICES.txt": text_of(inside, own, reuse_sources(root)),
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
    # The archive has the guide inside, where nobody finds it before the install.
    beside.append(Path(shutil.copy2(root / GUIDE, out / GUIDE.name)))
    subjects = {archive.name: digest}
    command = str(_brand(root)["command"])
    (out / "homebrew").mkdir(exist_ok=True)
    if app is not None:
        image = out / f"{command}-desktop-{version}-{release['platform']}.dmg"
        shutil.copyfile(app, image)
        beside.append(image)
        subjects[image.name] = sha256_of(image)
        cask = out / "homebrew" / f"{command}-desktop.rb"
        cask.write_text(render_cask(root, image, subjects[image.name], version), encoding="utf-8")
    sums = out / "SHA256SUMS"
    lines = [f"{digest}  {archive.name}"]
    lines += [f"{sha256_of(path)}  {path.name}" for path in beside]
    sums.write_text("\n".join(lines) + "\n", encoding="utf-8")
    provenance = out / "provenance.intoto.json"
    provenance.write_text(
        json.dumps(_provenance(root, subjects, epoch, version), indent=2) + "\n",
        encoding="utf-8",
    )
    formula = out / "homebrew" / f"{command}.rb"
    formula.write_text(render_formula(root, archive, digest, version), encoding="utf-8")
    return {
        "archive": archive,
        "sums": sums,
        "sbom": out / "sbom.cdx.json",
        "provenance": provenance,
        "notices": out / "NOTICES.txt",
        "formula": formula,
        **({} if app is None else {"image": image, "cask": cask}),
        **{name: out / name for name in (*KIT, GUIDE.name)},
    }


def _provenance(root: Path, subjects: dict[str, str], epoch: int, version: str) -> dict[str, Any]:
    named = [{"name": name, "digest": {"sha256": sum_}} for name, sum_ in subjects.items()]
    return {
        "_type": "https://in-toto.io/Statement/v1",
        "subject": named,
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
        said = dist.metadata.json
        licence = str(said.get("license_expression") or said.get("license") or "NOASSERTION")
        found.append(Shipped("python", name, version, licence, tuple(texts)))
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


def arguments() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="release.py")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--parts", type=Path, help="the folder that parts.py has built")
    parser.add_argument("--version")
    parser.add_argument("--desktop", action="store_true", help="build the desktop app too")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = arguments().parse_args(argv)
    try:
        check_committed(args.root)
        folder = args.parts or args.out / "parts"
        if args.parts is None:
            make(args.root, folder)
            if args.desktop:
                build_app(args.root, folder)
        done = build(args.root, whole(folder), args.out, version=args.version)
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 2
    for role, path in done.items():
        print(f"{role}: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
