"""The harness itself as the author of a change of the harness.

It reads `{"step": …, "tree": …, "order": …}` and gives the order to `run` of the command line. That
works in that folder like in every project: with the tools, the limits and the sandbox of a run that
nobody watches. So it may change files there, and what would need a yes is refused. The kernel knows
the run as a trial, and nobody learns from it. At its end it starts no tests of the project: those
of the first step have to fail, and the engine looks at both steps itself.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Final

PROGRAM: Final = Path(__file__).resolve().parents[3] / "packages/cli/src/bin.ts"
NODE: Final = Path(__file__).resolve().parents[3] / ".venv/bin/node"
_FAILED: Final = 400


def main(arguments: list[str] | None = None) -> int:
    options = argparse.ArgumentParser(prog="harness_evolve.core.by_harness", description=__doc__)
    options.add_argument("--app-home", type=Path, required=True)
    options.add_argument("--model", required=True, help="PROVIDER/MODEL, and no other one")
    options.add_argument("--max-cost", help="USD, for each of the two steps")
    options.add_argument("--max-tokens", type=int, help="for each of the two steps")
    given = options.parse_args(arguments)
    asked = json.load(sys.stdin)
    words = ["run", "-", "--json", "--no-servers", "--no-check"]
    words += ["--mode", "accept-edits"]
    words += ["--model", given.model, "--project", asked["tree"], "--budget", "large"]
    words += ["--max-cost", given.max_cost] if given.max_cost else []
    words += ["--max-tokens", str(given.max_tokens)] if given.max_tokens else []
    done = subprocess.run(
        [str(NODE), str(PROGRAM), *words],
        input=asked["order"],
        cwd=asked["tree"],
        env={**os.environ, "APP_HOME": str(given.app_home), "HARNESS_ORIGIN": "evolve_trial"},
        capture_output=True,
        text=True,
        check=False,
    )
    try:
        said: dict[str, Any] = json.loads(done.stdout)
        usage = said["usage"]
    except (ValueError, KeyError, TypeError):
        print(done.stderr.strip()[-_FAILED:] or "the run gave no receipt", file=sys.stderr)
        return 1
    counted = [
        usage[name] for name in ("input_uncached_tokens", "input_cached_tokens", "output_tokens")
    ]
    # Nothing was read from a cache when nobody says so. The other two are known or they are not.
    is_known = counted[0] is not None and counted[2] is not None
    is_local = usage.get("cost_source") == "local_unpriced"
    answer = {
        "text": said.get("answer") or "",
        "tokens": sum(one or 0 for one in counted) if is_known else None,
        "cost_usd": 0.0 if is_local else usage["cost_usd"],
    }
    json.dump(answer, sys.stdout, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
