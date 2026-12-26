"""Runs the real upgrade of lifecycle.py and stops it after one step, so that a test can end it
there. It lives in the tests and is not shipped: the program has no such option.

    python3.12 hold_upgrade.py STEP upgrade --place ... (the arguments of lifecycle.py)
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import lifecycle


def main(argv: list[str]) -> int:
    step, rest = argv[0], argv[1:]
    original = lifecycle._write_json

    def held(path: Path, data: dict[str, object]) -> None:
        original(path, data)
        steps = data.get("steps") or []
        if path.name == "journal.json" and steps and steps[-1] == step:  # type: ignore[index]
            sys.stdout.write(f"held at {step}\n")
            sys.stdout.flush()
            while True:
                time.sleep(60)

    lifecycle._write_json = held
    return lifecycle.main(rest)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
