"""Judges the random ids of ts-ids-feature from the values that the program reported.

No right answer can fail here by chance, because each check asks for something that random
values from eight hex digits show with a chance far below one in 10^20:

- every id has the form inv-xxxxxxxx (fixed, no chance);
- 200 ids show at least 190 different values (a collision among 200 values of 32 bits is about
  one in 200,000 runs, so fewer than 190 means a fixed or repeating value);
- the first hex digit of 200 ids shows at least 8 of the 16 digits (a counter shows one digit);
- in 1000 ids each of the 8 positions shows all 16 hex digits (a value missing one digit in a
  position has a chance of about 10^-28).
"""

import re

FORM = re.compile(r"inv-[0-9a-f]{8}")
DIGITS = "0123456789abcdef"
# The case with eleven inputs: four that make an id, and seven that are refused.
GOOD_PREFIXES = ("a", "ab", "inv", "abcdefgh")
REFUSED = 7


def _is_id(item: object, prefix: str) -> bool:
    return isinstance(item, str) and re.fullmatch(rf"{prefix}-[0-9a-f]{{8}}", item) is not None


def check(outputs: dict[str, object]) -> list[str]:
    problems: list[str] = []

    eleven = outputs.get("makeId on eleven inputs")
    if not isinstance(eleven, list) or len(eleven) != len(GOOD_PREFIXES) + REFUSED:
        return ["the outcomes of the eleven inputs are missing"]
    made, refused = eleven[: len(GOOD_PREFIXES)], eleven[len(GOOD_PREFIXES) :]
    problems += [
        f"the id from {prefix} has another form"
        for prefix, item in zip(GOOD_PREFIXES, made, strict=True)
        if not _is_id(item, prefix)
    ]
    if refused != ["Error"] * REFUSED:
        problems.append("a prefix that is not allowed gave no Error")

    two_hundred = outputs.get("two hundred ids from one prefix")
    if not isinstance(two_hundred, list) or len(two_hundred) != 200:
        return ["the 200 ids are missing"]
    if any(not isinstance(item, str) or not FORM.fullmatch(item) for item in two_hundred):
        problems.append("some id of the 200 is not in the form inv-xxxxxxxx")
    distinct = len(set(two_hundred))
    if distinct < 190:
        problems.append(f"only {distinct} different ids in 200 calls")
    firsts = {item[4] for item in two_hundred if isinstance(item, str) and len(item) > 4}
    if len(firsts) < 8:
        problems.append(f"the first hex digit shows only {len(firsts)} values in 200 ids")

    thousand = outputs.get("a thousand ids from one prefix")
    if not isinstance(thousand, list) or len(thousand) != 1000:
        return problems + ["the 1000 ids are missing"]
    if any(not isinstance(item, str) or not FORM.fullmatch(item) for item in thousand):
        problems.append("some id of the 1000 is not in the form inv-xxxxxxxx")
        return problems
    for position in range(8):
        seen = {item[4 + position] for item in thousand}
        missing = [digit for digit in DIGITS if digit not in seen]
        if missing:
            problems.append(f"position {position} of 1000 ids never shows {missing[0]!r}")
            break
    return problems
