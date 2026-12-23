"""What the exercises share: names and chance texts from the seed, the two languages, and the
limits."""

from __future__ import annotations

from collections.abc import Mapping

from harness_eval.drafts import digest, pick, token

# A model that needs more than this for one exercise does not pass it.
TEXT_LIMITS = {"time_limit_s": 300, "token_limit": 100_000}
CODE_LIMITS = {"time_limit_s": 600, "token_limit": 200_000}
LONG_LIMITS = {"time_limit_s": 1_200, "token_limit": 500_000}

_NAMES = (
    "amber", "birch", "cedar", "delta", "ember", "fjord", "grove", "heron", "indigo", "jasper",
    "kelp", "larch", "maple", "nectar", "onyx", "pebble", "quartz", "raven", "sorrel", "tundra",
    "umber", "violet", "willow", "yarrow",
)  # fmt: skip


def language_of(index: int) -> str:
    """Every second exercise is in Greek, so nobody passes a family in one language alone."""
    return "el" if index % 2 else "en"


def said_in(language: str, *, en: str, el: str) -> str:
    return el if language == "el" else en


def names(seed: bytes, label: str, count: int) -> list[str]:
    """So many different names. Each has a chance ending, so none of them is known from before."""
    start = pick(seed, f"{label}-start", 0, len(_NAMES) - 1)
    return [
        f"{_NAMES[(start + 5 * step) % len(_NAMES)]}_{token(seed, f'{label}-{step}', 3)}"
        for step in range(count)
    ]


def tokens(seed: bytes, label: str, count: int) -> list[str]:
    """So many texts that nobody can guess."""
    return [digest(seed, "token", label, str(step))[:12] for step in range(count)]


def fill(text: str, words: Mapping[str, object]) -> str:
    """Puts each word where `%name%` stands. Code has braces of its own, so `format` cannot be
    used."""
    for name, word in words.items():
        text = text.replace(f"%{name}%", str(word))
    return text
