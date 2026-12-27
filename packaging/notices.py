"""The notices of a release: each library that is inside it, with the text of its licence files
(plan section 16.6). The archive has one file of them, and so has the desktop app."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sbom import key_of


@dataclass(frozen=True)
class Shipped:
    """A library that is inside the archive, with the texts of its licence files."""

    ecosystem: str
    name: str
    version: str
    licence: str
    texts: tuple[tuple[str, str], ...]

    @property
    def key(self) -> tuple[str, str, str]:
        return key_of(self.ecosystem, self.name, self.version)


def text_of(found: list[Shipped], own: list[str], sources: list[tuple[str, str, Any]]) -> str:
    lines = [
        "Third-party libraries inside this release, with the text of their licence files.",
        "The components that are only for building are in sbom.cdx.json (harness:in-archive).",
        "A missing licence file is written as such, never guessed.",
        "",
    ]
    for item in found:
        lines.append(f"== {item.ecosystem}:{item.name}@{item.version}  licence: {item.licence}")
        if not item.texts:
            lines.append("(no licence file in the package)")
        for filename, text in item.texts:
            lines += [f"-- {filename}", text.rstrip("\n")]
        lines.append("")
    lines.append(f"## own crates of the program: {', '.join(own)}")
    lines.append("(the program's own code, under the licence of the project: not third-party)")
    lines.append("")
    for name, licence, texts in sources:
        lines.append(f"## vendored source {name} ({licence})")
        for filename, text in texts:
            lines += [f"-- {filename}", text.rstrip("\n")]
        lines.append("")
    return "\n".join(lines) + "\n"
