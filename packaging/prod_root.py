"""The production folder of a release: the production dependencies, installed offline.

    python3.12 prod_root.py --root CHECKOUT --target FOLDER [--filter PACKAGE]

It copies the manifests of the workspace (no source, no tests) and runs
`pnpm install --prod --frozen-lockfile --offline --filter <package>` with the hoisted linker, so
that every dependency is a real folder. The lock file decides the versions, and nothing is fetched.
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
WORKSPACE = ("packages/*", "vendor/pi-agent", "apps/web")


def make(root: Path, target: Path, selected: str | None = None) -> Path:
    """Installs the production dependencies of one package of `root`, and of those that it needs,
    into `target`. Without a name it is the command line. Returns `target`."""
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
    selected = selected or manifest()["release"]["prod_filter"]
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
    parser.add_argument("--filter")
    args = parser.parse_args(argv)
    try:
        make(args.root, args.target, args.filter)
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 2
    print(f"production folder: {args.target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
