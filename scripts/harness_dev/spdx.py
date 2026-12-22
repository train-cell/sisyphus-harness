"""Evaluate SPDX license expressions against a list of allowed licenses."""

from __future__ import annotations

import re
from collections.abc import Set as AbstractSet

TOKEN = re.compile(r"\s*(\(|\)|[A-Za-z0-9.+-]+)")


class SpdxError(ValueError):
    """The expression is not valid SPDX. An unclear license is never treated as allowed."""


def tokenize(expression: str) -> list[str]:
    tokens: list[str] = []
    position = 0
    text = expression.strip()
    while position < len(text):
        match = TOKEN.match(text, position)
        if not match:
            raise SpdxError(f"cannot read license expression: {expression!r}")
        tokens.append(match.group(1))
        position = match.end()
    if not tokens:
        raise SpdxError("empty license expression")
    return tokens


class _Parser:
    """Grammar: expression = term (OR term)*, term = factor (AND factor)*, factor = (..) or id."""

    def __init__(self, tokens: list[str], allowed: AbstractSet[str]) -> None:
        self.tokens = tokens
        self.position = 0
        self.allowed = allowed

    def peek(self) -> str | None:
        return self.tokens[self.position] if self.position < len(self.tokens) else None

    def take(self) -> str:
        token = self.peek()
        if token is None:
            raise SpdxError("license expression ends too early")
        self.position += 1
        return token

    def expression(self) -> bool:
        result = self.term()
        while (self.peek() or "").upper() == "OR":
            self.take()
            result = self.term() or result
        return result

    def term(self) -> bool:
        result = self.factor()
        while (self.peek() or "").upper() == "AND":
            self.take()
            result = self.factor() and result
        return result

    def factor(self) -> bool:
        token = self.take()
        if token == "(":
            result = self.expression()
            if self.take() != ")":
                raise SpdxError("missing closing parenthesis in license expression")
            return result
        if token == ")" or token.upper() in {"AND", "OR", "WITH"}:
            raise SpdxError(f"unexpected {token!r} in license expression")
        name = token
        if (self.peek() or "").upper() == "WITH":
            self.take()
            name = f"{token} WITH {self.take()}"
        return name in self.allowed


def is_allowed(expression: str, allowed: AbstractSet[str]) -> bool:
    """True when the license choice offered by the expression can be met by allowed licenses."""
    # Cargo's old "MIT/Apache-2.0" form means OR.
    parser = _Parser(tokenize(expression.replace("/", " OR ")), allowed)
    result = parser.expression()
    if parser.peek() is not None:
        raise SpdxError(f"unexpected {parser.peek()!r} in license expression {expression!r}")
    return result
