"""The cells of a Jupyter notebook with what they have printed. Pictures and pages are named."""

from __future__ import annotations

import json
from typing import Any

from harness_documents.errors import broken
from harness_documents.lines import Lines


def read(data: bytes, lines: Lines) -> None:
    try:
        book = json.loads(data.decode("utf-8-sig"))
    except (ValueError, RecursionError) as problem:
        raise broken("it is no notebook, or it is damaged") from problem
    cells = book.get("cells") if isinstance(book, dict) else None
    if not isinstance(cells, list):
        raise broken("it is no notebook of version 4, which has a list of cells")
    for number, cell in enumerate(cells, start=1):
        if not isinstance(cell, dict):
            raise broken(f"cell {number} is none")
        lines.title(f"cell {number}, {cell.get('cell_type', 'unknown')}")
        _add(lines, cell.get("source"))
        outputs = cell.get("outputs")
        for output in outputs if isinstance(outputs, list) else []:
            if isinstance(output, dict):
                _output(output, lines)


def _output(output: dict[str, Any], lines: Lines) -> None:
    if output.get("output_type") == "error":
        lines.add(f"output: {output.get('ename', 'error')}: {output.get('evalue', '')}")
        return
    given = output.get("data")
    data = given if isinstance(given, dict) else {"text/plain": output.get("text")}
    text = data.get("text/plain")
    if text:
        lines.add("output:")
        _add(lines, text)
    for kind in sorted(str(name) for name in data if name != "text/plain"):
        lines.add(f"output: [{kind}, not shown]")


def _add(lines: Lines, text: object) -> None:
    """A text of a notebook is one text or a list of its lines."""
    whole = "".join(map(str, text)) if isinstance(text, list) else text
    if isinstance(whole, str):
        for line in whole.splitlines():
            lines.add(line)
