"""Which exercises these are: a version for people, and a digest of all that decides a result.

`policy/ability.json` names both. When an exercise or a judge changes, older measurements do not
count any more, because they were taken with another ruler (plan Appendix J2 and J3).
"""

from __future__ import annotations

import hashlib
import math
from pathlib import Path

from harness_eval import drafts
from harness_eval.graders.integrity import INSTALLED

VERSION = "1"
_Z = 1.96
_HERE = Path(__file__).resolve().parent


def suite_digest() -> str:
    """The exercises, the kit that they are made with, and the judges."""
    ours = [*sorted(_HERE.glob("*.py")), Path(drafts.__file__).resolve()]
    digest = hashlib.sha256()
    for path in ours:
        digest.update(f"{path.name}\0{hashlib.sha256(path.read_bytes()).hexdigest()}\0".encode())
    for path, value in INSTALLED.items():
        digest.update(f"{path.parent.name}/{path.name}\0{value}\0".encode())
    return digest.hexdigest()


def lower_bound(passed: int, attempts: int) -> float:
    """The lower end of the 95 % Wilson interval: what a model can do at least, as far as so few
    attempts can tell. Without attempts nothing is known, and that is 0."""
    if not 0 <= passed <= attempts:
        raise ValueError(f"{passed} of {attempts} cannot be")
    if attempts == 0:
        return 0.0
    share = passed / attempts
    square = _Z * _Z / attempts
    middle = share + square / 2
    spread = _Z * math.sqrt((share * (1 - share) + square / 4) / attempts)
    return max(0.0, (middle - spread) / (1 + square))
