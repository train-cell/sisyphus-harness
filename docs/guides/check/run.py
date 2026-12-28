"""Runs the documentation check of this repository: `python3.12 docs/guides/check/run.py`.

Its tests are in docs/guides/check/tests. The check itself is in the package doc_check.
"""

import sys
from pathlib import Path


def run() -> int:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from doc_check.check import main

    return main(sys.argv[1:])


if __name__ == "__main__":
    raise SystemExit(run())
