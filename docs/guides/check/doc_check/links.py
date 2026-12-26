"""Links inside the repository and their anchors. Skeleton for the red run."""

from pathlib import Path

from doc_check.model import Problem


def check_links(root: Path, path: str, text: str) -> list[Problem]:
    return []


def anchors(text: str) -> set[str]:
    return set()
