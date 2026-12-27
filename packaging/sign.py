"""Signing and notarizing a release: the commands in their order, for the owner to run.

    python3.12 sign.py --parts PARTS --dist FOLDER --dry-run
    python3.12 sign.py --parts PARTS --dist FOLDER --execute   (refused: only the owner does it)
    python3.12 sign.py --dist FOLDER --test-key FOLDER         (a key made for the test)

Every program and every library of machine code is signed in the folder of the parts, before the
archive is packed: a sum that was made earlier would name other bytes. The service of Apple takes no
tar.gz, so it gets the same signed files in a zip, and that zip is not part of the release. The
desktop app is signed before its image is made, and the image gets the ticket of Apple.

The identity is the NAME of a certificate in the keychain of the owner, given in the environment
variable RELEASE_SIGN_IDENTITY. Without it the script stops with a text and signs nothing. The
notarization profile is the name of a stored profile, given in RELEASE_NOTARY_PROFILE. The release
build never runs this script, and no test uses a real identity (plan section 16.6, section 19.5).
"""

from __future__ import annotations

import argparse
import os
import shlex
import subprocess
import sys
from pathlib import Path

from contents import PACKAGING, Refused, manifest

IDENTITY = "RELEASE_SIGN_IDENTITY"
PROFILE = "RELEASE_NOTARY_PROFILE"


# The first bytes of a file with machine code of macOS: one processor, or several in one file.
MACHINE_CODE = (b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")


def machine_code(parts: Path) -> list[Path]:
    """Every file of the parts that macOS runs or loads, and that goes into the archive."""
    found = []
    for name in ("bin", "modules/node_modules", "library"):
        for path in sorted((parts / name).rglob("*")):
            if path.is_symlink() or not path.is_file():
                continue
            is_other = path.parent.parent.name == "prebuilds" and (
                path.parent.name != manifest()["contents"]["prebuilds"]
            )
            with path.open("rb") as handle:
                if handle.read(4) in MACHINE_CODE and not is_other:
                    found.append(path)
    if not found:
        raise Refused("ERR_PARTS", f"{parts} has no program: run parts.py first")
    return found


def steps(parts: Path, dist: Path, identity: str, profile: str) -> list[list[str]]:
    """Every command of a signed release, in the order it must run."""
    files = [str(path) for path in machine_code(parts)]
    for_apple = str(dist.with_name(dist.name + "-for-notarization.zip"))
    sign = ["codesign", "--force", "--options", "runtime", "--timestamp", "--sign", identity]
    release = ["python3.12", str(PACKAGING / "release.py"), "--parts", str(parts)]
    to_apple = ["--keychain-profile", profile, "--wait"]
    desktop: list[list[str]] = []
    for app in map(str, sorted((parts / "desktop").glob("*.app"))):
        image = str(Path(app).with_suffix(".dmg"))
        desktop += [
            [*sign, app],
            ["codesign", "--verify", "--strict", "--verbose=2", app],
            ["python3.12", str(PACKAGING / "desktop.py"), "--image", str(parts / "desktop")],
            [*sign[:2], "--timestamp", "--sign", identity, image],
            ["xcrun", "notarytool", "submit", image, *to_apple],
            ["xcrun", "stapler", "staple", image],
        ]
    return [
        *([*sign, path] for path in files),
        ["codesign", "--verify", "--strict", "--verbose=2", *files],
        ["zip", "-q", for_apple, *files],
        ["xcrun", "notarytool", "submit", for_apple, *to_apple],
        *desktop,
        [*release, "--out", str(dist)],
        ["sh", "-c", f"cd {shlex.quote(str(dist))} && shasum -a 256 -c SHA256SUMS"],
    ]


def identity_or_stop(environ: dict[str, str]) -> str:
    identity = environ.get(IDENTITY, "")
    if not identity:
        raise Refused(
            "ERR_NO_IDENTITY",
            f"no signing identity: set {IDENTITY} to the name of your certificate. "
            "Nothing was signed.",
        )
    return identity


def sign_with_test_key(sums: Path, folder: Path) -> Path:
    """Signs the sums file with an ECDSA P-256 key made here, and checks the signature.

    LibreSSL on this computer has no Ed25519, so the test key is P-256 with SHA-256.
    """
    key = folder / "test-key.pem"
    public = folder / "test-key.pub.pem"
    signature = folder / "SHA256SUMS.sig"
    commands = [
        [
            "openssl",
            "genpkey",
            "-algorithm",
            "EC",
            "-pkeyopt",
            "ec_paramgen_curve:P-256",
            "-out",
            str(key),
        ],
        ["openssl", "pkey", "-in", str(key), "-pubout", "-out", str(public)],
        ["openssl", "dgst", "-sha256", "-sign", str(key), "-out", str(signature), str(sums)],
        [
            "openssl",
            "dgst",
            "-sha256",
            "-verify",
            str(public),
            "-signature",
            str(signature),
            str(sums),
        ],
    ]
    for command in commands:
        done = subprocess.run(command, capture_output=True, text=True, check=False)
        if done.returncode != 0:
            raise Refused("ERR_SIGN", f"{command[1]} failed: {done.stderr.strip()[-200:]}")
    return signature


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sign.py")
    parser.add_argument("--dist", type=Path, required=True)
    parser.add_argument("--parts", type=Path, help="the folder that parts.py has built")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--test-key", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.test_key is not None:
            signature = sign_with_test_key(args.dist / "SHA256SUMS", args.test_key)
            print(f"signed with a test key: {signature}")
            return 0
        identity = identity_or_stop(dict(os.environ))
        if args.parts is None:
            raise Refused("ERR_ARGS", "name the folder that parts.py has built with --parts")
        profile = os.environ.get(PROFILE, "<profile>")
        for command in steps(args.parts, args.dist, identity, profile):
            print("would run: " + " ".join(shlex.quote(part) for part in command))
        if args.execute:
            raise Refused("ERR_NOT_HERE", "the real run is the owner's, on the release computer")
        return 0
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 3


if __name__ == "__main__":
    raise SystemExit(main())
