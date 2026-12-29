"""Takes every command of a README in a new clone: `python3.12 docs/guides/check/fresh_clone.py`.

The clone has the last commit of this checkout, so commit first. It lies in the temporary folder of
the system with a home of its own, and both are removed afterwards. The packages come out of the
caches of this checkout: run `scripts/setup.sh` here once. To see that no other step needs the
network, start it behind `scripts/no-network.sh`.

The build of the kernel in release mode takes minutes and gigabytes. `--no-build` leaves it out, and
says so. The kernel that runs is always the one for tests of this checkout (`.cache/target/debug`):
the other one would write into your keychain.
"""

import argparse
import shutil
import sys
import tempfile
from pathlib import Path


def run() -> int:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from doc_check.clone import make_clone, walk
    from doc_check.home import SHORT, new_home, remove_home
    from doc_check.page import page_problems

    parser = argparse.ArgumentParser(prog="fresh_clone", description=__doc__.split("\n", 1)[0])
    parser.add_argument("--readme", default="README.md", help="which text to follow")
    parser.add_argument("--no-build", action="store_true", help="leave the build of the kernel out")
    args = parser.parse_args()
    folder = Path(tempfile.mkdtemp(prefix="clone-", dir=SHORT)).resolve()
    home = new_home()
    try:
        clone = folder / "checkout"
        print(f"a new clone of {make_clone(clone)}", flush=True)
        text = (clone / args.readme).read_text(encoding="utf-8")
        problems = walk(args.readme, text, clone, home, build=not args.no_build)
        # The text sends its reader to the page too, and no block of it can hold a server.
        problems = problems or page_problems(args.readme, clone, home)
    finally:
        remove_home(home)
        shutil.rmtree(folder, ignore_errors=True)
    for problem in problems:
        print(problem)
    print(f"fresh clone: {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(run())
