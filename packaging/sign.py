"""Signing and notarizing a release: a dry run, or the real steps with an identity the owner gives.

    python3.12 sign.py --dist FOLDER --dry-run
    python3.12 sign.py --dist FOLDER --execute   (needs RELEASE_SIGN_IDENTITY, see below)
    python3.12 sign.py --test-key FOLDER --dist FOLDER   (a key made for the test, in its folder)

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

from contents import PACKAGING, Refused

IDENTITY = "RELEASE_SIGN_IDENTITY"
PROFILE = "RELEASE_NOTARY_PROFILE"


def steps(dist: Path, archive: Path, identity: str, profile: str) -> list[list[str]]:
    """Every command of a signed release, in the order it must run: the kernel is signed before the
    archive is packed, so that the sums name the signed kernel; the archive is notarized after
    that, and the sums are checked last."""
    kernel = dist / "kernel" / "harness-kernel"
    return [
        [
            "codesign",
            "--force",
            "--options",
            "runtime",
            "--timestamp",
            "--sign",
            identity,
            str(kernel),
        ],
        ["codesign", "--verify", "--strict", "--verbose=2", str(kernel)],
        [
            "python3.12",
            str(PACKAGING / "release.py"),
            "--kernel",
            str(kernel),
            "--out",
            str(dist),
        ],
        ["xcrun", "notarytool", "submit", str(archive), "--keychain-profile", profile, "--wait"],
        ["shasum", "-a", "256", "-c", str(dist / "SHA256SUMS")],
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
    parser.add_argument("--archive", type=Path)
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
        archive = args.archive or next(args.dist.glob("*.tar.gz"))
        profile = os.environ.get(PROFILE, "<profile>")
        for command in steps(args.dist, archive, identity, profile):
            print("would run: " + " ".join(shlex.quote(part) for part in command))
        if args.execute:
            raise Refused("ERR_NOT_HERE", "the real run is the owner's, on the release computer")
        return 0
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 3


if __name__ == "__main__":
    raise SystemExit(main())
