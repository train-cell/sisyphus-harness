"""What the overlay needs from the tools of the project itself (`scripts/`): the rule which files
are protected. It is the same code that lists them for the seal, so two answers cannot differ."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Final

ROOT: Final = Path(__file__).resolve().parents[3]
if str(ROOT / "scripts") not in sys.path:
    sys.path.append(str(ROOT / "scripts"))

from harness_dev.ring0 import RULES as RING0  # noqa: E402
from harness_dev.ring0 import is_ring0  # noqa: E402
from harness_dev.ring0 import parse_rules as rules_in  # noqa: E402

__all__ = ["RING0", "ROOT", "is_ring0", "rules_in"]
