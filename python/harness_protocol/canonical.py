"""Canonical JSON (ADR 0001): sorted keys by code point, no spaces, numbers in ECMAScript form.

The same value gives the same bytes in Rust, TypeScript and Python. Digests are taken over these
bytes.
"""

from __future__ import annotations

import hashlib
import json
import math
from decimal import Decimal


def canonical_json(value: object) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int | float):
        return number_text(float(value))
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(item) for item in value) + "]"
    if isinstance(value, dict):
        pairs = [
            f"{json.dumps(key, ensure_ascii=False)}:{canonical_json(value[key])}"
            for key in sorted(value)
        ]
        return "{" + ",".join(pairs) + "}"
    raise TypeError(f"{type(value).__name__} is not JSON")


def canonical_sha256(value: object) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def number_text(number: float) -> str:
    """ECMAScript Number::toString: the shortest digits that read back to the same double."""
    if not math.isfinite(number):
        raise ValueError("NaN and Infinity have no JSON form")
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
