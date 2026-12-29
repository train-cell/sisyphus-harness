"""stands in: the played model of `played_arm.py`, for a pack that has more than one tool. It calls
the one that the task speaks of, where the other one calls the first.

    python played_arm_of_many.py <folder of the parts> <what.json>

It is a file of its own, because the stored run of G1 (`evals/experiments/recorded/g1.json`) was
played with the other one and names its digest. A change there makes that run count no more.
"""

import json
import subprocess
import sys
from pathlib import Path

from tests.harness_evolve.prove import played_arm


def called(part: Path, prompt: str) -> str | None:
    """What the tool that the task speaks of answers for its input."""
    entry = next(part.glob("*/entry.mjs"), None)
    if entry is None:
        return None
    tools = json.loads(entry.with_name("tools.json").read_text(encoding="utf-8"))
    tool = next(one for one in tools if one["description"] in prompt)
    given = json.loads(prompt.split("```json\n", 1)[1].split("\n```", 1)[0])
    asked = json.dumps({"tool": tool["name"], "args": given})
    command = ["node", "--input-type=module", "-e", played_arm.CALLS, entry.as_uri(), asked]
    done = subprocess.run(command, capture_output=True, text=True, check=True, timeout=60)
    return json.dumps(json.loads(done.stdout), ensure_ascii=False)


if __name__ == "__main__":
    # stands in: the model that chooses the tool, which is outside of us like the rest of this arm
    played_arm.called = called
    sys.exit(played_arm.main(Path(sys.argv[1]), Path(sys.argv[2])))
