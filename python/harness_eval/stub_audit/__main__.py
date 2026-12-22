"""Command line: `python -m harness_eval.stub_audit [--root DIR] [PATH ...]`.

Exit 0: nothing found. 1: findings. 2: the audit could not run, which is never a pass.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import tomllib
from fnmatch import fnmatch
from pathlib import Path

from harness_eval.stub_audit.audit import audit_file, language_of


def load_exclusions(policy: Path) -> list[str]:
    data = tomllib.loads(policy.read_text(encoding="utf-8"))
    entries = data.get("exclude", [])
    for entry in entries:
        if not str(entry.get("reason", "")).strip():
            raise ValueError(f"{policy}: exclusion {entry.get('path')!r} has no reason")
    return [str(entry["path"]) for entry in entries]


def candidate_files(root: Path) -> list[str]:
    result = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        capture_output=True,
        text=True,
        check=True,
    )
    return sorted({name for name in result.stdout.split("\0") if name and (root / name).is_file()})


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="stub_audit", description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--policy", type=Path)
    parser.add_argument("paths", nargs="*")
    options = parser.parse_args(argv)
    root = options.root.resolve()
    try:
        excluded = load_exclusions(options.policy or root / "policy" / "stub-audit.toml")
        names = options.paths or candidate_files(root)
        chosen = [
            name
            for name in names
            if language_of(name) and not any(fnmatch(name, pattern) for pattern in excluded)
        ]
        if not chosen and not options.paths:
            raise ValueError(f"found no source file in {root}")
        findings = [item for name in chosen for item in audit_file(root, name)]
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"stub_audit: could not run: {error}", file=sys.stderr)
        return 2
    for finding in findings:
        print(finding.render())
    print(f"stub_audit: {len(findings)} finding(s) in {len(chosen)} file(s)", file=sys.stderr)
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
