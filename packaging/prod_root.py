"""The production folder of a release: the production dependencies, installed offline.

    python3.12 prod_root.py --root CHECKOUT --target FOLDER

It copies the manifests of the packages that the program starts (no source, no tests, no Studio)
and runs `pnpm install --prod --frozen-lockfile --offline --filter <prod_filter>` with the hoisted
linker, so that every dependency is a real folder. The lock file decides the versions, and nothing
is fetched from the net.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

from contents import Refused, manifest

MANIFESTS = ("package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml")
WORKSPACE = ("packages/*", "vendor/pi-agent")


def make(root: Path, target: Path) -> Path:
    """Installs the production dependencies of `root` into `target`. Returns `target`."""
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise Refused("ERR_PROD", "pnpm is missing: the production folder cannot be made")
    if target.exists():
        raise Refused("ERR_EXISTS", f"{target} is there already")
    target.mkdir(parents=True)
    for name in MANIFESTS:
        shutil.copy2(root / name, target / name)
    for pattern in WORKSPACE:
        for folder in sorted(root.glob(pattern)):
            card = folder / "package.json"
            if card.is_file():
                relative = folder.relative_to(root)
                (target / relative).mkdir(parents=True, exist_ok=True)
                shutil.copy2(card, target / relative / "package.json")
    env = {**os.environ, "pnpm_config_node_linker": "hoisted", "pnpm_config_offline": "true"}
    selected = manifest()["release"]["prod_filter"]
    done = subprocess.run(
        [pnpm, "install", "--prod", "--frozen-lockfile", "--offline", "--filter", selected],
        cwd=target,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if done.returncode != 0:
        raise Refused("ERR_PROD", f"pnpm refused the production install: {done.stderr[-300:]}")
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="prod_root.py")
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--target", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        make(args.root, args.target)
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 2
    print(f"production folder: {args.target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
