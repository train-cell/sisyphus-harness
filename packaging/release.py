"""The release build: archive, checksums, SBOM, provenance, notices and the Homebrew formula.

    python3.12 release.py --kernel K --out FOLDER [--version V]

Built from a git checkout, with the release kernel (`cargo build --release --locked --offline`).
Everything it writes is local: nothing is signed, uploaded or published (plan section 16.6).
"""

from __future__ import annotations

import argparse
import datetime
import gzip
import io
import json
import re
import shutil
import subprocess
import sys
import tarfile
import tomllib
from pathlib import Path
from typing import Any

from archive import sha256_of
from contents import PACKAGING, ROOT, Member, Refused, commit_of, manifest, plan
from sbom import build_sbom, packages_of

KIT = ("installer.py", "lifecycle.py", "archive.py", "contents.py", "manifest.toml")


def write_archive(members: list[Member], out: Path, epoch: int) -> str:
    """A tar.gz whose bytes depend only on the members: sorted names, fixed times and owners."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for member in sorted(members, key=lambda item: item.arcname):
            data = member.bytes()
            info = tarfile.TarInfo(member.arcname)
            info.size = len(data)
            info.mtime = epoch
            info.mode = 0o755 if member.executable else 0o644
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            tar.addfile(info, io.BytesIO(data))
    temporary = out.with_name(out.name + ".partial")
    with (
        temporary.open("wb") as handle,
        gzip.GzipFile(filename="", mode="wb", fileobj=handle, mtime=0) as packed,
    ):
        packed.write(raw.getvalue())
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


def build(
    root: Path,
    kernel: Path,
    out: Path,
    *,
    version: str | None = None,
    extra: tuple[tuple[str, Path], ...] = (),
    modules: Path | None = None,
) -> dict[str, Path]:
    """Writes every file of one release into `out`. Returns the paths by their role."""
    release = manifest()["release"]
    version = version or str(release["version"])
    epoch = _commit_time(root)
    members = plan(root, kernel, extra=extra, version=version, modules=modules)
    out.mkdir(parents=True, exist_ok=True)
    archive = out / f"{_brand(root)['command']}-{version}-{release['platform']}.tar.gz"
    digest = write_archive(members, archive, epoch)
    kit = []
    for name in KIT:
        shutil.copy2(PACKAGING / name, out / name)
        kit.append(out / name)
    sums = out / "SHA256SUMS"
    lines = [f"{digest}  {archive.name}"]
    lines += [f"{sha256_of(path)}  {path.name}" for path in kit]
    sums.write_text("\n".join(lines) + "\n", encoding="utf-8")
    sbom = out / "sbom.cdx.json"
    document = build_sbom(root, version, _iso(epoch))
    sbom.write_text(json.dumps(document, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    provenance = out / "provenance.intoto.json"
    provenance.write_text(
        json.dumps(_provenance(root, archive, digest, epoch, version), indent=2) + "\n",
        encoding="utf-8",
    )
    notices = out / "NOTICES.txt"
    notices.write_text(_notices(packages_of(root)), encoding="utf-8")
    formula_folder = out / "homebrew"
    formula_folder.mkdir(exist_ok=True)
    formula = formula_folder / f"{_brand(root)['command']}.rb"
    formula.write_text(render_formula(root, archive, digest, version), encoding="utf-8")
    return {
        "archive": archive,
        "sums": sums,
        "sbom": sbom,
        "provenance": provenance,
        "notices": notices,
        "formula": formula,
        **{path.name: path for path in kit},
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
                "metadata": {"invocationId": "local", "finishedOn": _iso(epoch)},
            },
        },
    }


def _notices(found: list[Any]) -> str:
    lines = [
        "Third-party components of this release, from the lock files (the same list as the",
        "licence gate, scripts/licenses.py). A missing licence is written as such, never guessed.",
        "",
    ]
    lines += [f"{item.label}  {item.license or 'NOASSERTION'}" for item in found]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="release.py")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--kernel", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--version")
    parser.add_argument("--modules", type=Path, help="the production folder of prod_root.py")
    args = parser.parse_args(argv)
    try:
        done = build(args.root, args.kernel, args.out, version=args.version, modules=args.modules)
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 2
    for role, path in done.items():
        print(f"{role}: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
