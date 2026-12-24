"""Starts the grader for the arena. Which task it judges comes through standard input: everybody on
this computer can read the arguments of a program, and an arm that works at the same moment would
find the folder with the answers there.
"""

from __future__ import annotations

import json
import sys

from harness_eval.graders.__main__ import main

if __name__ == "__main__":
    try:
        arguments = json.load(sys.stdin)
        if not (isinstance(arguments, list) and all(isinstance(one, str) for one in arguments)):
            raise ValueError("this is no list of texts")
    except (ValueError, RecursionError) as error:
        # Python ends a crash with 1, and here 1 means a failed answer.
        print(f"judge: the arena did not say what to judge: {error}", file=sys.stderr)
        raise SystemExit(2) from None
    raise SystemExit(main(["grade", *arguments]))
