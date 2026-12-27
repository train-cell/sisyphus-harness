"""stands in: a model that writes a change of the program, which is outside of us. It works in the
real checkout that it is given, and does there what a file says.

    python written_author.py <what.json>

`what.json` has for each step the files that come (`null`: the file goes away), lines of a shell
that run after them, what the answer cost, and whether the program ends in an error.
"""

import json
import subprocess
import sys
from pathlib import Path


def main(told: Path) -> int:
    asked = json.load(sys.stdin)
    with told.with_suffix(".asked").open("a", encoding="utf-8") as file:
        file.write(json.dumps(asked, ensure_ascii=False) + "\n")
    what = json.loads(told.read_text(encoding="utf-8"))[asked["step"]]
    tree = Path(asked["tree"])
    for name, text in what.get("files", {}).items():
        place = tree / name
        if text is None:
            place.unlink()
            continue
        place.parent.mkdir(parents=True, exist_ok=True)
        place.write_text(text, encoding="utf-8")
    if "shell" in what:
        subprocess.run(["/bin/sh", "-c", what["shell"]], cwd=tree, check=True)
    if "fails" in what:
        print(what["fails"], file=sys.stderr)
        return 1
    print(json.dumps({"text": "έτοιμο", "tokens": what.get("tokens", 900), "cost_usd": 0.0}))
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1])))
