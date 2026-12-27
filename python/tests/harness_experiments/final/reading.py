"""Reads the tables of the page, for the tests."""

from __future__ import annotations


def section(page: str, heading: str) -> str:
    """The text under one heading of the second level, up to the next one."""
    start = page.index(f"\n## {heading}") + 1
    end = page.find("\n## ", start)
    return page[start : len(page) if end == -1 else end]


def rows(text: str) -> list[list[str]]:
    """The cells of each body row of the tables in a text; headers and rules are left out."""
    found: list[list[str]] = []
    in_table = False
    for line in text.splitlines():
        if not line.startswith("|"):
            in_table = False
        elif not in_table:
            in_table = True
        elif not line.startswith("| ---"):
            found.append([cell.strip() for cell in line.strip("|").split(" | ")])
    return found


def by_name(text: str, columns: int = 1) -> dict[str, list[str]]:
    """The rows by the words in their first columns."""
    return {" ".join(cells[:columns]): cells for cells in rows(text)}
