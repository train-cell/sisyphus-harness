"""Canonical JSON (ADR 0001): sorted keys by code point, no spaces, numbers in ECMAScript form.

The same value gives the same bytes in Rust, TypeScript and Python. Digests are taken over these
bytes.
"""

from __future__ import annotations

import hashlib
import json
from decimal import Decimal

from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.kind import is_well_formed, kind_of


def canonical_json(value: object) -> str:
    """The canonical text. Raises ContractError for a value that JSON cannot hold."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int | float):
        if kind_of(value) is None:
            raise ContractError(ErrorCode.JSON_NUMBER, "", "the number has no JSON form")
        return number_text(float(value))
    if isinstance(value, str):
        return _string_text(value)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(item) for item in value) + "]"
    if isinstance(value, dict) and kind_of(value) == "object":
        pairs = [f"{_string_text(key)}:{canonical_json(value[key])}" for key in sorted(value)]
        return "{" + ",".join(pairs) + "}"
    raise ContractError(ErrorCode.SCHEMA_TYPE, "", f"{type(value).__name__} is not JSON")


def _string_text(text: str) -> str:
    if not is_well_formed(text):
        raise ContractError(ErrorCode.JSON_UNICODE, "", "half a surrogate pair is not text")
    return json.dumps(text, ensure_ascii=False)


def canonical_sha256(value: object) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def number_text(number: float) -> str:
    """ECMAScript Number::toString: the shortest digits that read back to the same finite double."""
    if number == 0:
        return "0"
    sign = "-" if number < 0 else ""
    digits, exponent = _shortest_digits(abs(number))
    k = len(digits)
    n = exponent + k
    if k <= n <= 21:
        body = digits + "0" * (n - k)
    elif 0 < n <= 21:
        body = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        body = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        mantissa = digits[0] + ("." + digits[1:] if k > 1 else "")
        body = f"{mantissa}e{'+' if e >= 0 else '-'}{abs(e)}"
    return sign + body


def _shortest_digits(number: float) -> tuple[str, int]:
    """Digits without leading or trailing zeros, and the power of ten of the last digit."""
    _sign, digit_tuple, exponent = Decimal(repr(number)).as_tuple()
    raw = "".join(str(digit) for digit in digit_tuple).lstrip("0")
    stripped = raw.rstrip("0")
    return stripped, int(exponent) + len(raw) - len(stripped)
