"""Pattern rules of the dialect (ADR 0001): one form for three engines, and no slow ones.

Python and JavaScript try one way after another. When a loop can read the same text in two ways, a
text that almost matches makes them try every combination, and each letter doubles the time. So the
generator refuses such loops. A map key has no length limit, so this is a matter of safety.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field

QUANTIFIER = re.compile(r"\{([0-9]+)(,([0-9]*))?\}")
# Escapes that keep their meaning in JavaScript (u flag), Python and the Rust regex crate.
ESCAPE_OUTSIDE = set("\\^$.|?*+()[]{}")
ESCAPE_INSIDE = set("\\]^-[")
# Set operators of the Rust regex crate. The dialect leaves them out, so all three engines agree.
CLASS_OPERATORS = ("&&", "~~", "--")
MAX_REPEAT = 1000
# Characters after every repetition is written out. The Rust engine builds them all.
MAX_EXPANDED = 5000
LAST_CHARACTER = 0x10FFFF

Span = tuple[int, int]


def normalize_pattern(body: str) -> str:
    """Rewrite a dialect pattern (without its ^ and $) into the one form all three engines read.

    Only the escapes in ESCAPE_OUTSIDE and ESCAPE_INSIDE stay escaped; other punctuation is written
    as itself. Anything the dialect leaves out is refused with the reason.
    """
    out: list[str] = []
    index = 0
    while index < len(body):
        char = body[index]
        if char == "\\":
            out.append(_escaped(body, index, ESCAPE_OUTSIDE))
            index += 2
        elif char == "[":
            text, index = _character_class(body, index)
            out.append(text)
        elif char == "{":
            match = QUANTIFIER.match(body, index)
            if match is None:
                raise ValueError('"{" must start a quantifier such as {2,5}')
            out.append(match.group(0))
            index = match.end()
        else:
            _check_plain(body, index)
            out.append(char)
            index += 1
    result = "".join(out)
    limits = [int(n) for m in QUANTIFIER.finditer(result) for n in (m[1], m[3]) if n]
    if any(limit > MAX_REPEAT for limit in limits):
        raise ValueError(f"a repetition count is at most {MAX_REPEAT}")
    try:
        re.compile(f"(?:{result})")
    except re.error as error:
        raise ValueError(f"pattern does not compile: {error}") from error
    _Reader(result).check()
    return result


def _escaped(body: str, index: int, keep: set[str]) -> str:
    nxt = body[index + 1 : index + 2]
    if not nxt or not nxt.isascii() or nxt.isalnum() or nxt.isspace() or not nxt.isprintable():
        raise ValueError("only escaped punctuation is allowed in a pattern")
    return "\\" + nxt if nxt in keep else nxt


def _check_plain(body: str, index: int) -> None:
    char = body[index]
    nxt = body[index + 1 : index + 2]
    if char == "(" and nxt == "?":
        raise ValueError("lookaround and special groups are outside the dialect")
    if char in "?*+" and nxt in ("?", "+"):
        raise ValueError("lazy or possessive quantifiers are outside the dialect")
    if char in ".^$}]":
        raise ValueError(f'"{char}" must be escaped in a pattern')


def _character_class(body: str, start: int) -> tuple[str, int]:
    """The class that starts at `start` in its normalized form, and the index after it."""
    opening = "[^" if body.startswith("[^", start) else "["
    index = start + len(opening)
    content = ""
    while index < len(body) and body[index] != "]":
        if body[index] == "\\":
            content += _escaped(body, index, ESCAPE_INSIDE)
            index += 2
            continue
        if body[index] == "[":
            raise ValueError('"[" inside a character class is outside the dialect; escape it')
        content += body[index]
        index += 1
    if index >= len(body):
        raise ValueError("a character class is not closed")
    if not content:
        raise ValueError('an empty or leading "]" in a character class is outside the dialect')
    # Checked in the normalized text: an escaped "&" loses its backslash, because JavaScript
    # refuses the escape, and two of them would become the operator.
    for operator in CLASS_OPERATORS:
        if operator in content:
            raise ValueError(f'"{operator}" inside a character class is a set operator in Rust')
    return f"{opening}{content}]", index + 1


@dataclass(frozen=True)
class _Part:
    """A piece of a pattern: the places where it can start and end, and whether it can be empty.
    `size` counts its characters with every repetition written out."""

    first: frozenset[int] = frozenset()
    last: frozenset[int] = frozenset()
    empty: bool = True
    size: int = 0


@dataclass
class _Reader:
    """Reads a normalized pattern into its places (one for each character or class) and the steps
    between them. That is the position automaton of the pattern."""

    text: str
    index: int = 0
    places: list[list[Span]] = field(default_factory=list)
    steps: dict[int, set[int]] = field(default_factory=dict)

    def check(self) -> None:
        part = self.choice(top=True)
        if part.size > MAX_EXPANDED:
            raise ValueError(f"the pattern is too large: over {MAX_EXPANDED} characters expanded")
        if self.has_two_ways():
            raise ValueError(TWO_WAYS)

    def peek(self) -> str:
        return self.text[self.index : self.index + 1]

    def choice(self, top: bool = False) -> _Part:
        options = [self.sequence()]
        while self.peek() == "|":
            if top:
                raise ValueError('"|" must stand in a group: ^(a|b)$, because ^a|b$ is not whole')
            self.index += 1
            options.append(self.sequence())
        if sum(option.empty for option in options) > 1:
            raise ValueError("two choices of a group can be empty; write it with one")
        return _Part(
            frozenset().union(*(option.first for option in options)),
            frozenset().union(*(option.last for option in options)),
            any(option.empty for option in options),
            sum(option.size for option in options),
        )

    def sequence(self) -> _Part:
        whole = _Part()
        while self.peek() not in ("", "|", ")"):
            part = self.repeated(self.atom())
            self.connect(whole.last, part.first)
            whole = _Part(
                whole.first | part.first if whole.empty else whole.first,
                whole.last | part.last if part.empty else part.last,
                whole.empty and part.empty,
                whole.size + part.size,
            )
        return whole

    def atom(self) -> _Part:
        if self.peek() == "(":
            self.index += 1
            part = self.choice()
            self.index += 1
            return part
        if self.peek() == "[":
            spans = self.class_spans()
        else:
            code = self.character()
            spans = [(code, code)]
        self.places.append(spans)
        place = frozenset({len(self.places) - 1})
        return _Part(place, place, False, 1)

    def repeated(self, part: _Part) -> _Part:
        low, high = self.quantifier()
        # Empty text may be read in one way only: (a?)? has two, and a loop around it doubles them.
        if part.empty and (low, high) != (1, 1):
            raise ValueError("a repeated or optional group can be empty; write it without that")
        # Two or more rounds of a counted repetition are as slow as a loop, so they count as one.
        if high is None or high > 1:
            self.connect(part.last, part.first)
        return _Part(part.first, part.last, part.empty or low == 0, part.size * (high or 1))

    def quantifier(self) -> tuple[int, int | None]:
        simple: dict[str, tuple[int, int | None]] = {"?": (0, 1), "*": (0, None), "+": (1, None)}
        if self.peek() in simple:
            self.index += 1
            return simple[self.text[self.index - 1]]
        match = QUANTIFIER.match(self.text, self.index)
        if match is None:
            return 1, 1
        self.index = match.end()
        low = int(match[1])
        if match[2] is None:
            return low, low
        return low, int(match[3]) if match[3] else None

    def character(self) -> int:
        if self.peek() == "\\":
            self.index += 1
        self.index += 1
        return ord(self.text[self.index - 1])

    def class_spans(self) -> list[Span]:
        self.index += 1
        negated = self.peek() == "^"
        self.index += negated
        spans: list[Span] = []
        while self.peek() != "]":
            low = high = self.character()
            if self.peek() == "-" and self.text[self.index + 1] != "]":
                self.index += 1
                high = self.character()
            spans.append((low, high))
        self.index += 1
        return _others(spans) if negated else spans

    def connect(self, sources: frozenset[int], targets: frozenset[int]) -> None:
        for source in sources:
            known = self.steps.setdefault(source, set())
            if known & targets:
                # The same step twice: a loop directly around a loop, as in (a+)+.
                raise ValueError(TWO_WAYS)
            known |= targets

    def has_two_ways(self) -> bool:
        """True when one text leads from a place back to itself along two different routes."""
        pairs: dict[Span, set[Span]] = {}

        def after(pair: Span) -> set[Span]:
            if pair not in pairs:
                pairs[pair] = {
                    (one, two)
                    for one in self.steps.get(pair[0], ())
                    for two in self.steps.get(pair[1], ())
                    if _overlap(self.places[one], self.places[two])
                }
            return pairs[pair]

        for place in range(len(self.places)):
            reached = _reach((place, place), after)
            apart = {pair for pair in reached if pair[0] != pair[1]}
            if any((place, place) in _reach(pair, after) for pair in apart):
                return True
        return False


TWO_WAYS = "a repetition can read the same text in two ways, which is slow; write one way"


def _reach(start: Span, after: Callable[[Span], set[Span]]) -> set[Span]:
    seen: set[Span] = set()
    pending = [start]
    while pending:
        for pair in after(pending.pop()) - seen:
            seen.add(pair)
            pending.append(pair)
    return seen


def _overlap(left: list[Span], right: list[Span]) -> bool:
    return any(a <= d and c <= b for a, b in left for c, d in right)


def _others(spans: list[Span]) -> list[Span]:
    """Every character outside the spans."""
    found: list[Span] = []
    start = 0
    for low, high in sorted(spans):
        if low > start:
            found.append((start, low - 1))
        start = max(start, high + 1)
    if start <= LAST_CHARACTER:
        found.append((start, LAST_CHARACTER))
    return found
