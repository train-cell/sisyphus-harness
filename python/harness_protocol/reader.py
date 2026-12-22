"""Strict reader of JSON text (ADR 0001). It refuses what `json.loads` accepts silently.

Duplicate keys, NaN and Infinity, numbers that overflow a double or have more than 1000 characters,
lone surrogates, nesting deeper than 64 levels and text above the size limit are all errors. The
first error in the text wins.
Integral numbers within the safe range become `int`; every other number becomes `float`.
"""

from __future__ import annotations

import math

from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.rules import SAFE_MAX

MAX_DEPTH = 64
# The size limit when the caller names none: 4 MiB, the largest line of the kernel protocol.
DEFAULT_MAX_BYTES = 4 << 20
# The longest number literal. A double needs far fewer, and the languages differ about huge ones.
MAX_NUMBER_LENGTH = 1000
JsonValue = None | bool | int | float | str | list["JsonValue"] | dict[str, "JsonValue"]
_WHITESPACE = " \t\n\r"
_ESCAPES = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}
_DIGITS = "0123456789"
_HEX = "0123456789abcdefABCDEF"


def parse_strict(text: str, max_bytes: int = DEFAULT_MAX_BYTES) -> JsonValue:
    """Read one JSON value. Raises ContractError with a code from ADR 0001 and an empty path."""
    if len(text.encode("utf-8", errors="surrogatepass")) > max_bytes:
        raise ContractError(ErrorCode.JSON_SIZE, "", f"text is larger than {max_bytes} bytes")
    reader = _Reader(text)
    value = reader.value(0)
    reader.skip_whitespace()
    if reader.index != len(text):
        raise _syntax("text continues after the value")
    return value


def _syntax(message: str) -> ContractError:
    return ContractError(ErrorCode.JSON_SYNTAX, "", message)


class _Reader:
    def __init__(self, text: str) -> None:
        self.text = text
        self.index = 0

    def peek(self) -> str:
        return self.text[self.index] if self.index < len(self.text) else ""

    def skip_whitespace(self) -> None:
        while self.index < len(self.text) and self.text[self.index] in _WHITESPACE:
            self.index += 1

    def value(self, enclosing: int) -> JsonValue:
        self.skip_whitespace()
        char = self.peek()
        if char == "{":
            return self.obj(enclosing + 1)
        if char == "[":
            return self.arr(enclosing + 1)
        if char == '"':
            return self.string()
        if char == "t":
            return self.word("true", True)
        if char == "f":
            return self.word("false", False)
        if char == "n":
            return self.word("null", None)
        if char == "-" or (char != "" and char in _DIGITS):
            return self.number()
        if self.text.startswith(("NaN", "Infinity"), self.index):
            raise ContractError(ErrorCode.JSON_NUMBER, "", "NaN and Infinity are not JSON numbers")
        raise _syntax("a value is expected here")

    def word(self, literal: str, value: JsonValue) -> JsonValue:
        if not self.text.startswith(literal, self.index):
            raise _syntax(f"{literal} is misspelled")
        self.index += len(literal)
        return value

    def obj(self, depth: int) -> dict[str, JsonValue]:
        if depth > MAX_DEPTH:
            raise ContractError(ErrorCode.JSON_DEPTH, "", f"nested deeper than {MAX_DEPTH} levels")
        self.index += 1
        result: dict[str, JsonValue] = {}
        self.skip_whitespace()
        if self.peek() == "}":
            self.index += 1
            return result
        while True:
            self.skip_whitespace()
            if self.peek() != '"':
                raise _syntax("an object key is expected here")
            key = self.string()
            if key in result:
                raise ContractError(ErrorCode.JSON_DUPLICATE_KEY, "", "the same key appears twice")
            self.skip_whitespace()
            if self.peek() != ":":
                raise _syntax("a colon is expected after a key")
            self.index += 1
            result[key] = self.value(depth)
            self.skip_whitespace()
            char = self.peek()
            if char == "}":
                self.index += 1
                return result
            if char != ",":
                raise _syntax("a comma or a closing brace is expected")
            self.index += 1

    def arr(self, depth: int) -> list[JsonValue]:
        if depth > MAX_DEPTH:
            raise ContractError(ErrorCode.JSON_DEPTH, "", f"nested deeper than {MAX_DEPTH} levels")
        self.index += 1
        items: list[JsonValue] = []
        self.skip_whitespace()
        if self.peek() == "]":
            self.index += 1
            return items
        while True:
            items.append(self.value(depth))
            self.skip_whitespace()
            char = self.peek()
            if char == "]":
                self.index += 1
                return items
            if char != ",":
                raise _syntax("a comma or a closing bracket is expected")
            self.index += 1

    def string(self) -> str:
        self.index += 1
        chunks: list[str] = []
        while True:
            if self.index >= len(self.text):
                raise _syntax("the string is not closed")
            char = self.text[self.index]
            if char == '"':
                self.index += 1
                return "".join(chunks)
            if char == "\\":
                chunks.append(self.escape())
                continue
            if ord(char) < 0x20:
                raise _syntax("a control character must be escaped")
            if 0xD800 <= ord(char) <= 0xDFFF:
                raise ContractError(ErrorCode.JSON_UNICODE, "", "a lone surrogate is not text")
            chunks.append(char)
            self.index += 1

    def escape(self) -> str:
        code = self.text[self.index + 1 : self.index + 2]
        if code in _ESCAPES:
            self.index += 2
            return _ESCAPES[code]
        if code != "u":
            raise _syntax("an unknown escape")
        unit = self.hex4(self.index + 2)
        self.index += 6
        if 0xDC00 <= unit <= 0xDFFF:
            raise ContractError(ErrorCode.JSON_UNICODE, "", "a lone low surrogate")
        if not 0xD800 <= unit <= 0xDBFF:
            return chr(unit)
        if self.text[self.index : self.index + 2] != "\\u":
            raise ContractError(ErrorCode.JSON_UNICODE, "", "a high surrogate needs a low one")
        low = self.hex4(self.index + 2)
        if not 0xDC00 <= low <= 0xDFFF:
            raise ContractError(ErrorCode.JSON_UNICODE, "", "a high surrogate needs a low one")
        self.index += 6
        return chr(0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00))

    def hex4(self, start: int) -> int:
        digits = self.text[start : start + 4]
        if len(digits) != 4 or any(char not in _HEX for char in digits):
            raise _syntax("a \\u escape needs four hex digits")
        return int(digits, 16)

    def number(self) -> JsonValue:
        if self.text.startswith("-Infinity", self.index):
            raise ContractError(ErrorCode.JSON_NUMBER, "", "-Infinity is not a JSON number")
        start = self.index
        i = self.index
        if self.text[i] == "-":
            i += 1
        i = self.integer_end(i)
        if self.text[start:i] in ("-", ""):
            raise _syntax("a digit is expected")
        if i < len(self.text) and self.text[i] == ".":
            j = self.run_end(i + 1)
            if j == i + 1:
                raise _syntax("a digit is expected after the point")
            i = j
        if i < len(self.text) and self.text[i] in "eE":
            i += 1
            if i < len(self.text) and self.text[i] in "+-":
                i += 1
            j = self.run_end(i)
            if j == i:
                raise _syntax("a digit is expected in the exponent")
            i = j
        if i - start > MAX_NUMBER_LENGTH:
            raise ContractError(ErrorCode.JSON_NUMBER, "", "the number has too many characters")
        self.index = i
        number = float(self.text[start:i])
        if not math.isfinite(number):
            raise ContractError(ErrorCode.JSON_NUMBER, "", "the number is larger than a double")
        if number.is_integer() and abs(number) <= SAFE_MAX:
            return int(number)
        return number

    def integer_end(self, start: int) -> int:
        """The end of an integer part: a single zero, or a run of digits. JSON forbids leading
        zeros."""
        if start < len(self.text) and self.text[start] == "0":
            return start + 1
        return self.run_end(start)

    def run_end(self, start: int) -> int:
        """The index after the run of digits that starts at `start` (fractions may start with
        zero)."""
        i = start
        while i < len(self.text) and self.text[i] in _DIGITS:
            i += 1
        return i
