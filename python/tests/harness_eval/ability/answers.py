"""The right answers of all exercises of a seed, for tests that play a model (plan S:A6). The seed
comes over stdin, and one line of JSON for each exercise goes out. Only a test that chose the seed
itself can ask: a measurement makes a new one and says it to nobody."""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

from harness_eval.ability.families import FAMILIES, exercise
from harness_eval.graders.authoring import write_task
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task

EACH = 12


def _files(folder: Path) -> dict[str, str]:
    return {
        path.relative_to(folder).as_posix(): path.read_text(encoding="utf-8")
        for path in sorted(folder.rglob("*"))
        if path.is_file()
    }


def main() -> int:
    seed = bytes.fromhex(sys.stdin.readline().strip())
    with tempfile.TemporaryDirectory(prefix="answers-") as name:
        place = Path(name)
        for family in FAMILIES:
            for index in range(EACH):
                draft = exercise(seed, family, index)
                folder = place / draft["id"]
                write_task(folder, draft)
                spec = load_task(folder)
                work = place / f"{draft['id']}-work"
                materialize(spec, spec.good, work)
                before, after = draft["repo"], _files(work)
                line = {
                    "family": family,
                    "index": index,
                    "language": draft["request_language"],
                    "prompt": draft["prompt"],
                    "files": before,
                    "write": {k: v for k, v in after.items() if before.get(k) != v},
                    "remove": sorted(set(before) - set(after)),
                    "final_text": spec.good.final_text or "",
                }
                print(json.dumps(line, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
