"""The header of a note file: the lines between two `---` lines at the top, in YAML.

Every value is read as text, so nothing is guessed: `ai: no` stays "no" and a date stays as it was
written. A header that cannot be read is an error and never an empty header, because the part that
is lost could have been `ai: false`.
"""

from __future__ import annotations

import json
import re
from typing import Any, Final

import yaml

from harness_memory.errors import MemoryFailure

HEADER_LIMIT: Final = 16 * 1024
_FENCE: Final = re.compile(r"\A---[ \t]*\r?\n")
_END: Final = re.compile(r"^(?:---|\.\.\.)[ \t]*(?:\r?\n|\Z)", re.MULTILINE)
_RAW: Final = re.compile(
    r"[^\u0020-\u007e\u00a0-\ud7ff\ue000-\ufefe\uff00-\ufffd\U00010000-\U0010ffff]|[\u2028\u2029]"
)

type Value = str | list[str]
type Header = dict[str, Value]


class _TextLoader(yaml.BaseLoader):
    """Reads every scalar as text. References to other parts of the file are refused, because a few
    lines of them can stand for gigabytes; so is a key that is there twice."""

    def compose_node(self, parent: yaml.Node | None, index: Any) -> yaml.Node | None:
        if self.check_event(yaml.AliasEvent):
            raise yaml.YAMLError("references are not allowed in a header")
        return super().compose_node(parent, index)

    def construct_mapping(self, node: yaml.MappingNode, deep: bool = False) -> dict[Any, Any]:
        keys = [key.value for key, _ in node.value if isinstance(key, yaml.ScalarNode)]
        if len(keys) != len(node.value) or len({key.casefold() for key in keys}) != len(keys):
            raise yaml.YAMLError("a key is there twice or is not a word")
        return super().construct_mapping(node, deep)


def split(text: str) -> tuple[str, str]:
    """The text of the header and the body of a file."""
    text = text.removeprefix("\ufeff")
    start = _FENCE.match(text)
    if start is None:
        raise MemoryFailure("ERR_NOTE_HEADER", "the file does not start with a header (---)")
    end = _END.search(text, start.end(), start.end() + HEADER_LIMIT)
    if end is None:
        raise MemoryFailure("ERR_NOTE_HEADER", "the header has no end (---) or is too long")
    return text[start.end() : end.start()], text[end.end() :]


def read(header: str) -> Header:
    """The members of a header, with their names in small letters."""
    try:
        loaded = yaml.load(header, Loader=_TextLoader)
    except (yaml.YAMLError, RecursionError, ValueError) as problem:
        raise MemoryFailure(
            "ERR_NOTE_HEADER", f"the header is not readable: {_short(problem)}"
        ) from None
    if not isinstance(loaded, dict):
        raise MemoryFailure("ERR_NOTE_HEADER", "the header has no members")
    found: Header = {}
    for name, value in loaded.items():
        is_list = isinstance(value, list) and all(isinstance(item, str) for item in value)
        if is_list or isinstance(value, str):
            found[name.casefold()] = value
        else:
            # Another program may keep its own things here. For a member of ours this is a wrong
            # value.
            found[name.casefold()] = [json.dumps(value, ensure_ascii=False)]
    return found


def write(members: dict[str, Value | bool | float | None], body: str) -> str:
    """A whole file. Members without a value are left out."""
    lines = [
        f"{name}: {_flow(value)}\n" for name, value in members.items() if value not in (None, [])
    ]
    text = "---\n" + "".join(lines) + "---\n" + body
    return _proven(text, members, body)


def change(text: str, members: dict[str, Value | bool | float | None]) -> str:
    """The same file with some members set or taken out. All other lines stay as they are, with the
    comments and the order that a person gave them."""
    header, body = split(text)
    before = read(header)
    lines = header.splitlines(keepends=True)
    for name, value in members.items():
        new = [] if value in (None, []) else [f"{name}: {_flow(value)}\n"]
        place = _block(lines, name)
        if place is None:
            if lines and not lines[-1].endswith("\n"):
                lines[-1] += "\n"
            lines += new
        else:
            lines[place[0] : place[1]] = new
    changed = "---\n" + "".join(lines) + "---\n" + body
    kept: dict[str, Value | bool | float | None] = {
        name: value for name, value in before.items() if name not in members
    }
    return _proven(changed, {**kept, **members}, body)


def _block(lines: list[str], name: str) -> tuple[int, int] | None:
    """The lines of one member: its key and everything below it that belongs to it."""
    start = next(
        (
            number
            for number, line in enumerate(lines)
            if re.match(rf"""["']?{re.escape(name)}["']?[ \t]*:(?:\s|\Z)""", line, re.IGNORECASE)
        ),
        None,
    )
    if start is None:
        return None
    end = start + 1
    while end < len(lines) and re.match(r"[ \t]+\S|-(?:\s|\Z)|\s*\Z", lines[end]):
        end += 1
    return start, end


def _proven(text: str, members: dict[str, Value | bool | float | None], body: str) -> str:
    """The text, after reading it again: what was written is what will be read."""
    header, rest = split(text)
    wanted = {name: _plain(value) for name, value in members.items() if value not in (None, [])}
    if read(header) != wanted or rest != body:
        raise MemoryFailure(
            "ERR_NOTE_HEADER", "the header cannot be written in a way that reads back"
        )
    return text


def _plain(value: Value | bool | float | None) -> Value:
    if isinstance(value, bool):
        return "true" if value else "false"
    return repr(value) if isinstance(value, int | float) else value or ""


def _flow(value: Value | bool | float | None) -> str:
    if isinstance(value, list):
        return "[" + ", ".join(_quoted(item) for item in value) + "]"
    return _quoted(value) if isinstance(value, str) else str(_plain(value))


def _quoted(text: str) -> str:
    """The text in double quotes, with every sign that YAML does not take as itself written as
    \\u."""

    def escaped(match: re.Match[str]) -> str:
        return f"\\u{ord(match.group()):04x}"

    return _RAW.sub(escaped, json.dumps(text, ensure_ascii=False))


def _short(problem: Exception) -> str:
    mark = getattr(problem, "problem_mark", None)
    reason = getattr(problem, "problem", None) or str(problem) or type(problem).__name__
    # The text of the line stays out: the reason goes into lists that others read.
    return f"{reason}, line {mark.line + 2}" if mark is not None else str(reason)[:120]
