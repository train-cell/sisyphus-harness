"""docs/NETWORK.md, written out of the table of the network and the words of the privacy page.

The table is `NETWORK_ROWS` in packages/cli/src/work/network.ts, read by node in a temporary home
(network_rows.mjs). The words are the English part of the privacy page in
apps/web/src/studio/settings/words.ts, read as text, because that module draws the page
when it loads.
A test compares the page with what these two sources say.

Write the page again after a change of either source, from docs/guides/check:
    python -m doc_check.network --write
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

from doc_check.home import execute, new_home, remove_home

HERE = Path(__file__).resolve().parent
PAGE = "docs/NETWORK.md"
WORDS = "apps/web/src/studio/settings/words.ts"
TIMEOUT = 120.0
STRING = r'"((?:[^"\\\n]|\\.)*)"'


def _block(text: str, opening: int) -> str:
    """The text between the brace at `opening` and its closing brace."""
    depth = 0
    for index in range(opening, len(text)):
        if text[index] == "{":
            depth += 1
        elif text[index] == "}":
            depth -= 1
            if depth == 0:
                return text[opening + 1 : index]
    raise ValueError("a brace is not closed in the words")


def _section(text: str, name: str) -> str:
    """The text inside `name: { ... }`, the first one of the file (the English part comes first)."""
    found = re.search(rf"\b{name}: \{{", text)
    if found is None:
        raise ValueError(f"the words have no {name}")
    return _block(text, found.end() - 1)


def _strings(text: str) -> dict[str, str]:
    """Each `key: "value"` of a block, in order."""
    return {key: value for key, value in re.findall(rf"(\w+):\s*{STRING}", text)}


def words_of(text: str) -> dict[str, Any]:
    """The English words of the network part of the privacy page: its own words and its rows."""
    network = _section(text, "network")
    rows = _section(network, "rows")
    entries = {}
    for row_id, body in re.findall(r"(\w+): \{((?:[^{}])*)\}", rows):
        entries[row_id] = _strings(body)
    top = re.split(r"\w+: \{", network, maxsplit=1)[0]
    cannot = re.search(rf"cannotBeOff:\s*{STRING}", network)
    if cannot is None:
        raise ValueError("the words have no cannotBeOff")
    return {
        **_strings(top),
        "cannotBeOff": cannot.group(1),
        "columns": _strings(_section(network, "columns")),
        "reach": _strings(_section(network, "reach")),
        "defaults": _strings(_section(network, "defaults")),
        "rows": entries,
    }


def rows_of(root: Path, cache: Path) -> list[dict[str, Any]]:
    """The rows of the table, as node reads them in a temporary home that is removed after."""
    home = new_home(cache)
    try:
        result = execute(["node", str(HERE / "network_rows.mjs")], home, TIMEOUT)
    finally:
        remove_home(home)
    if result.timed_out or result.exit_code != 0:
        raise RuntimeError(f"the table of the network does not read: {result.output[-400:]}")
    rows: list[dict[str, Any]] = json.loads(result.output)
    return rows


def render(rows: list[dict[str, Any]], words: dict[str, Any]) -> str:
    """The page as text, from the rows and the English words."""
    about = words["about"]
    lines = [
        "# What may use the network",
        "",
        "<!-- Written by docs/guides/check/doc_check/network.py from the table of the network and "
        "the English words of the privacy page. Do not edit it by hand: change the table or the "
        "words, then run `python -m doc_check.network --write` from docs/guides/check. -->",
        "",
        about,
        "",
    ]
    for row in rows:
        text = words["rows"][row["id"]]
        off = text["off"] if row["canBeOff"] else words["cannotBeOff"]
        setting = f"`{row['setting']}`" if row["setting"] else "none"
        lines += [
            f"## {text['title']}",
            "",
            f"- **{words['columns']['reaches']}:** {words['reach'][row['reach']]}",
            f"- **{words['columns']['sends']}:** {text['sends']}",
            f"- **{words['columns']['fresh']}:** {words['defaults'][row['default']]}",
            f"- **{words['columns']['off']}:** {off}",
            f"- **{words['columns']['setting']}:** {setting}",
            f"- **Code:** {', '.join(f'`{path}`' for path in row['files'])}",
            "",
        ]
    return "\n".join(lines).rstrip("\n") + "\n"


def main(argv: list[str]) -> int:
    root = HERE.parents[3]
    if argv != ["--write"]:
        print("usage: python -m doc_check.network --write", file=sys.stderr)
        return 2
    words = words_of((root / WORDS).read_text(encoding="utf-8"))
    rows = rows_of(root, root / ".cache" / "check")
    (root / PAGE).write_text(render(rows, words), encoding="utf-8")
    print(f"wrote {PAGE}: {len(rows)} rows")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
