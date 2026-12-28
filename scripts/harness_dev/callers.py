"""Which functions only tests call (swarm order "small findings", point 7).

The names come from the rows of docs/trace/*.md: a name in backticks that is a function of the
program, and every function that a file named in a row exports. A call from code is any use of the
name outside a test file (an import, a reference as a value or a call count as use). A function
with no use from code but with uses from tests is listed as "only tests"; one with no use at all is
listed as "no caller". It is a text search, so it can miss a use that is made by a name built in
the program, for example through a registry that reads names from strings.

Run from the repository: `python3.12 scripts/harness_dev/callers.py --out FILE`.
"""

from __future__ import annotations

import argparse
import re
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

SOURCE = frozenset({".ts", ".tsx", ".py", ".rs"})
SKIP = frozenset(
    {
        "node_modules",
        "target",
        "dist",
        "build",
        "vendor",
        ".git",
        ".cache",
        ".worktrees",
        ".venv",
        "__pycache__",
        ".turbo",
    }
)
TEST_FOLDERS = frozenset({"test", "tests", "__tests__", "e2e"})
IDENTIFIER = re.compile(r"[A-Za-z_$][\w$]*")
NAMED = re.compile(r"`([A-Za-z_$][\w$]*)`")
TS_FUNCTION = re.compile(
    r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)"
)
TS_CONST = re.compile(
    r"^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|<|function\b)"
)
PY_DEF = re.compile(r"^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(")
RS_FN = re.compile(
    r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)"
)
TS_EXPORT = re.compile(r"^\s*export\s")
RS_PUB = re.compile(r"^\s*pub(?:\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?fn\s")


@dataclass(frozen=True)
class Found:
    name: str
    where: str
    kind: str
    tests: tuple[str, ...]


def is_test(rel: str) -> bool:
    parts = rel.split("/")
    name = parts[-1]
    return (
        any(part in TEST_FOLDERS for part in parts[:-1])
        or name.startswith("test_")
        or name == "conftest.py"
        or ".test." in name
        or ".spec." in name
        or name.endswith("_test.rs")
    )


def sources(root: Path) -> list[str]:
    found: list[str] = []
    for path in root.rglob("*"):
        rel = path.relative_to(root)
        if any(part in SKIP for part in rel.parts) or path.suffix not in SOURCE:
            continue
        if path.is_file():
            found.append(rel.as_posix())
    return sorted(found)


def definitions(line: str, rel: str) -> list[str]:
    """Names that a line defines as a function of the program."""
    names = []
    for pattern in (TS_FUNCTION, TS_CONST, PY_DEF, RS_FN):
        match = pattern.match(line)
        if match is not None:
            names.append(match.group(1))
    return names


def exported(line: str, rel: str) -> list[str]:
    """Names that a line exports, or that a Python module publishes at its top level."""
    if rel.endswith(".py"):
        match = PY_DEF.match(line)
        return (
            []
            if match is None or line.startswith((" ", "\t")) or match.group(1).startswith("_")
            else [match.group(1)]
        )
    if rel.endswith(".rs"):
        match = RS_FN.match(line)
        return [match.group(1)] if match and RS_PUB.match(line) else []
    names = []
    for pattern in (TS_FUNCTION, TS_CONST):
        match = pattern.match(line)
        if match is not None and TS_EXPORT.match(line):
            names.append(match.group(1))
    return names


def trace_rows(root: Path) -> list[str]:
    rows: list[str] = []
    for path in sorted((root / "docs/trace").glob("*.md")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.startswith("|") and not line.startswith(("| ID", "|---")):
                rows.append(line)
    return rows


def find(root: Path) -> list[Found]:
    files = sources(root)
    uses: dict[str, dict[str, set[str]]] = defaultdict(lambda: {"code": set(), "test": set()})
    defined: dict[str, str] = {}
    exports: dict[str, list[tuple[str, int]]] = defaultdict(list)
    for rel in files:
        test = is_test(rel)
        text = (root / rel).read_text(encoding="utf-8", errors="replace")
        for number, line in enumerate(text.splitlines(), start=1):
            own = definitions(line, rel)
            if not test:
                for name in own:
                    defined.setdefault(name, f"{rel}:{number}")
                for name in exported(line, rel):
                    exports[rel].append((name, number))
            for token in IDENTIFIER.findall(line):
                if token in own:
                    continue
                uses[token]["test" if test else "code"].add(rel)
    names: dict[str, str] = {}
    for row in trace_rows(root):
        for name in NAMED.findall(row):
            if name in defined:
                names.setdefault(name, defined[name])
        for path in re.findall(r"`([^`]+)`", row):
            if path in exports:
                for name, number in exports[path]:
                    names.setdefault(name, f"{path}:{number}")
    found = []
    for name, where in sorted(names.items()):
        use = uses.get(name, {"code": set(), "test": set()})
        if use["code"]:
            continue
        kind = "only tests" if use["test"] else "no caller"
        found.append(Found(name, where, kind, tuple(sorted(use["test"]))))
    return found


def markdown(found: list[Found]) -> str:
    rows = [
        f"| `{item.name}` | `{item.where}` | {item.kind} | "
        f"{', '.join(f'`{path}`' for path in item.tests) or 'none'} |"
        for item in found
    ]
    head = "| Function | Where | Called by | Tests that call it |\n| --- | --- | --- | --- |"
    return "\n".join([head, *rows]) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--out", type=Path, help="the file to write the list to")
    args = parser.parse_args(argv)
    text = markdown(find(args.root))
    if args.out is None:
        print(text, end="")
    else:
        args.out.write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
