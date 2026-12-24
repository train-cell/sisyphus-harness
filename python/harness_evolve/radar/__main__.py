"""The terminal of the radar: `python -m harness_evolve.radar ideas --home DIR [--lang el|en|both]`.

It lists the idea cards of the kernel in Greek, English or both, with control and invisible signs
made visible. It only reads: it starts no reading pass and no experiment.
"""

from __future__ import annotations

import argparse
from collections.abc import Sequence
from pathlib import Path

from harness_protocol.client import KernelClient

from harness_evolve.radar.cards import list_cards
from harness_evolve.radar.text import render_list

LANGUAGES = ("el", "en", "both")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m harness_evolve.radar")
    commands = parser.add_subparsers(dest="command", required=True)
    ideas = commands.add_parser("ideas", help="list the idea cards")
    ideas.add_argument("--home", required=True, type=Path, help="the home of the kernel")
    ideas.add_argument("--lang", choices=LANGUAGES, default="both")
    args = parser.parse_args(argv)
    with KernelClient.connect(args.home, "system") as system:
        cards = list_cards(system)
    print(render_list(cards, args.lang))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
