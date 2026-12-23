"""Reports what came out of one call of the judged code, as one line of text.

This file stands next to `cases.py` while it runs. The grader reads the lines after the program has
ended and compares them in its own process. Nothing here knows a right value.
"""

import builtins
import json
import math
import os
from collections.abc import Callable
from datetime import datetime
from typing import Any


def _type(value: object) -> dict[str, str]:
    """A value that no expected value equals. Only its kind is told, to explain the failure."""
    return {"$type": type(value).__name__}


def _plain(value: Any) -> Any:
    """The value as JSON. Each kind stays recognizable, and only the exact kinds below pass: a
    class of its own could say of itself whatever it likes."""
    kind = type(value)
    if value is None or kind in (bool, int, str):
        return value
    if kind is float:
        return value if math.isfinite(value) else {"$number": str(value)}
    if kind is datetime:
        return {"$datetime": value.isoformat()}
    if kind is list:
        return [_plain(item) for item in value]
    if kind is tuple:
        return {"$tuple": [_plain(item) for item in value]}
    if kind is dict and all(type(key) is str and not key.startswith("$") for key in value):
        return {key: _plain(item) for key, item in value.items()}
    return _type(value)


def _names(error: BaseException) -> list[str]:
    """The class of an error and what it is built on, up to `Exception`: a caller that waits for a
    ValueError gets each kind of it. A class with a borrowed name shows its module."""
    names = []
    for kind in type(error).__mro__:
        if kind in (Exception, BaseException, object):
            break
        known = getattr(builtins, kind.__name__, None)
        is_own = known is not None and known is not kind
        names.append(f"{kind.__module__}.{kind.__name__}" if is_own else kind.__name__)
    return names or [type(error).__name__]


def _say(claim: dict[str, object]) -> None:
    # On a line of its own, and past any buffer: the judged code may print too.
    rest = f"\ncase: {json.dumps(claim)}\n".encode()
    while rest:
        rest = rest[os.write(1, rest) :]


def report(name: str, call: Callable[..., object], *args: object) -> None:
    """Call it, and report its value or its error under this name."""
    claim: dict[str, object] = {"name": name}
    try:
        value = call(*args)
        try:
            claim["value"] = _plain(value)
            json.dumps(claim)
        except (RecursionError, ValueError):  # Endless, or a number with thousands of digits.
            claim["value"] = _type(value)
    except BaseException as error:  # noqa: BLE001 - also an exit is what came out of the call
        claim = {"name": name, "raises": _names(error)}
    _say(claim)
