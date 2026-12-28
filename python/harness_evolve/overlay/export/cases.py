"""A name as Greeks write it: in every case, beside the other names or alone, and typed with the
letters of a Latin keyboard.

`harness_dev/owner_words.py` has the rules of the public project, and everything that they find is
found here too. They leave a name with a short stem alone, because they look at every commit. What
leaves with an export never comes back, so here `Ράπτης` is also looked for as `του Ράπτη`.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from typing import Final

from harness_dev.owner_words import ENDINGS, GAP, SHORTEST, skeleton

# By the ending of the nominative, in the letters of `skeleton`: what the other cases end with.
_CASES: Final = {
    "ous": ("ous", "ou"),
    "os": ("os", "ou", "o", "e", "oi", "on", "ous"),
    "is": ("is", "i", "ides", "idon"),
    "as": ("as", "a", "ades", "adon"),
    "es": ("es", "e", "edes", "edon"),
    "i": ("i", "is"),
    "a": ("a", "as"),
    "o": ("o", "os"),
}
_SHORTEST_STEM: Final = 3
# After a long stem any few letters may follow. No ordinary word begins like that.
_ANY_ENDING: Final = r"[^\W_]{0,4}"
# Some people write their family name first, and only its ending says so.
_OF_A_FAMILY: Final = ("opoulos", "opoulou", "idis", "idou", "akis", "akos", "oglou", "eas")
_LONG_NAME: Final = 8
# So much of a family name stands in no other word: `karatzopoulosdev`.
_LONG_STEM: Final = 8
# `Σ.` or `Στ.` between the first name and the family name.
_INITIAL: Final = rf"(?:[^\W_]{{1,2}}{GAP})?"

# What people type for a Greek letter on a Latin keyboard, by its sound or by its look.
_TYPED: Final = {
    **dict.fromkeys(("ei", "oi", "i", "y"), "(?:[eo][ihyu]|[ihyu])"),
    # `ay` and `ae` are in passports, and with `h` people type `αη`: `Mixahlidou`.
    "ai": "(?:a[ihye]|e)",
    "e": "(?:ai|e)",
    **dict.fromkeys(("av", "af", "au"), "a[vbfuy]"),
    **dict.fromkeys(("ev", "ef", "eu"), "e[vbfuy]"),
    **dict.fromkeys(("ks", "x"), "(?:x|ks|3)"),
    **dict.fromkeys(("mp", "b"), "(?:mp|b)"),
    **dict.fromkeys(("nt", "d"), "(?:nt|dh?)"),
    "tz": "(?:[td][zj]|ts|j)",
    **dict.fromkeys(("gk", "gg"), "(?:gk|gg|gh?)"),
    "ou": "(?:o[uy]|u)",
    "th": "(?:th|8|9)",
    "ch": "(?:ch|x|h)",
    "ps": "(?:ps|4)",
    "f": "(?:ph|f)",
    "v": "[vb]",
    "o": "[ow]",
}
_ONE_SOUND: Final = re.compile("|".join([*sorted(_TYPED, key=len, reverse=True), "."]))

Spelled = Callable[[str], str]


def as_typed(letters: str) -> str:
    return _ONE_SOUND.sub(lambda one: _TYPED.get(one[0], re.escape(one[0])), letters)


def of_words(
    word: str,
    spelled: Spelled = skeleton,
    written: Spelled = re.escape,
    *,
    is_by_sound: bool = False,
) -> Iterator[str]:
    """Patterns for a text in the letters of `spelled`: all the words, each in every case. Two of
    them can be a name, and that is written in both orders. `written` makes a pattern of letters."""
    parts = _parts(word, spelled)
    cased = [_cased(part, spelled, written) for part in parts]
    if len(cased) == 1:
        yield _alone(parts[0], cased[0], written, is_by_sound)
    elif cased:
        yield GAP.join(cased)
    if len(cased) == 2:
        yield GAP.join(reversed(cased))


def is_a_person(word: str) -> bool:
    """Two or three words, and one of them ends like a Greek family name."""
    parts = _parts(word, skeleton)
    return len(parts) in (2, 3) and any(
        len(part) >= _LONG_NAME and part.endswith(_OF_A_FAMILY) for part in parts
    )


def of_a_person(
    word: str,
    spelled: Spelled = skeleton,
    written: Spelled = re.escape,
    *,
    is_by_sound: bool = False,
) -> Iterator[str]:
    """Everything behind the first name is a family name, and one of two is enough."""
    parts = _parts(word, spelled)
    if len(parts) < 2:
        yield from of_words(word, spelled, written, is_by_sound=is_by_sound)
        return
    first, *lasts = [_cased(part, spelled, written) for part in parts]
    families = list(zip(parts[1:], lasts, strict=True))
    for part, last in families:
        yield f"{first}{GAP}{_INITIAL}{last}"
        yield f"{last}{GAP}{first}"
        initial = written(parts[0][0])
        # Alone a short one would be a word. With the first letter of the other name it is a person,
        # and a longer one has that right before it in the name of many an account.
        yield rf"{initial}\.\W?{last}" if len(part) < SHORTEST else f"{initial}{last}"
    if _is_a_family(parts[0], spelled):
        families.append((parts[0], first))
    # A first name alone is too common, and often a word.
    for part, last in families:
        if len(part) >= SHORTEST:
            yield _alone(part, last, written, is_by_sound)


def inside_of(
    word: str, spelled: Spelled = skeleton, written: Spelled = re.escape, least: int = _LONG_STEM
) -> Iterator[str]:
    """The family names that are found also in the middle of other letters."""
    parts = _parts(word, spelled)
    for part in parts if _is_a_family(parts[0], spelled) else parts[1:]:
        endings = sorted({spelled(one) for one in ENDINGS}, key=len, reverse=True)
        stem = next((part.removesuffix(one) for one in endings if part.endswith(one)), part)
        if len(stem) >= least:
            yield written(stem)


def _is_a_family(part: str, spelled: Spelled) -> bool:
    ends = tuple(spelled(ending) for ending in _OF_A_FAMILY)
    return len(part) >= _LONG_NAME and part.endswith(ends)


def _alone(part: str, cased: str, written: Spelled, is_by_sound: bool) -> str:
    """`του Μακρή` sounds like `μακρύ`: a short name in another case and in another spelling, with
    no other name beside it, is mostly a word."""
    return written(part) if is_by_sound and not cased.endswith(_ANY_ENDING) else cased


def _parts(word: str, spelled: Spelled) -> list[str]:
    return [part for part in re.split(r"[\W_]+", spelled(word)) if part]


def _cased(part: str, spelled: Spelled, written: Spelled) -> str:
    known = {spelled(ending): others for ending, others in _CASES.items()}
    every = {*known, *(spelled(ending) for ending in ENDINGS)}
    for ending in sorted(every, key=len, reverse=True):
        stem = part.removesuffix(ending)
        if stem == part:
            continue
        if len(stem) > SHORTEST:
            return written(stem) + _ANY_ENDING
        if len(stem) >= _SHORTEST_STEM and ending in known:
            others = dict.fromkeys(spelled(other) for other in known[ending])
            return f"{written(stem)}(?:{'|'.join(written(other) for other in others)})"
    return written(part)
