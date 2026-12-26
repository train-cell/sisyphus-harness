"""Test support: makes the packaging modules importable. It replaces nothing of ours."""

from __future__ import annotations

import sys
from pathlib import Path

PACKAGING = Path(__file__).resolve().parents[1]
ROOT = PACKAGING.parent
if str(PACKAGING) not in sys.path:
    sys.path.insert(0, str(PACKAGING))
