"""Puts the documentation check on the import path of its tests."""

import sys
from pathlib import Path

CHECK = Path(__file__).resolve().parents[1]
if str(CHECK) not in sys.path:
    sys.path.insert(0, str(CHECK))
