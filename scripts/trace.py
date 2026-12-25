#!/usr/bin/env python3.12
"""Check that every requirement of the plan is linked to code, a test and a result (plan §19.3)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness_dev.plan_trace import main

if __name__ == "__main__":
    sys.exit(main())
