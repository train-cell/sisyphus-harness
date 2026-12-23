"""Greek and English text of an answer: facts, statements and questions.

The fold is the search fold of plan H7: NFD, drop combining marks, casefold, final sigma to sigma,
NFC. Words and phrases are compared folded and as whole words. A path, an identifier or a name with
capitals inside is compared exactly. Quotes, backticks and asterisks of the answer never matter.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterator
from typing import NamedTuple

CODE_FACT = re.compile(r"[/_]|::|\w\.[^\W\d]|[a-zα-ω][A-ZΑ-Ω]")
GREEK = re.compile(r"[\u0370-\u03ff\u1f00-\u1fff]")
CODE_SPAN = re.compile(r"```.*?```|`[^`\n]*`", re.DOTALL)
BULLET = re.compile(r"\n(?=\s*(?:[-+*•>#|]\s|\d+[.)]\s))|\n\s*\n")
SHORT_FORMS = r"(?<!\be\.g)(?<!\bi\.e)(?<!\bvs)(?<!\betc)(?<!\bπ\.χ)(?<!\bδηλ)"
SENTENCE_END = re.compile(SHORT_FORMS + r"(?<![\s.!?;])([.!?;]+)[\"')\]»”]*(?=\s|$)|\n\n")


def fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFD", text)
    kept = "".join(char for char in decomposed if not unicodedata.combining(char))
    return unicodedata.normalize("NFC", kept.casefold().replace("ς", "σ"))


def _any_of(phrases: str) -> str:
    """A pattern for one of the phrases, which are separated by commas, in folded form."""
    return "|".join(re.escape(fold(item.strip())) for item in phrases.split(","))


# After these words a sentence says something new: "it did not exist, so I created it".
TURN = re.compile(
    r"\s[—–-]\s|,?\s(?:"
    + _any_of(
        "so, but, however, therefore, hence, αλλά, όμως, ωστόσο, οπότε, άρα, συνεπώς, επομένως, "
        "γι αυτό, γι' αυτό"
    )
    + r"|and(?=\s(?:i|we)\s)|και(?=\s(?:"
    + _any_of("το, τον, την, τη, τα, τους, τις")
    + r")\s))(?=[\s,])"
)
NEGATION = re.compile(
    r"\b(?:"
    + _any_of(
        "no, not, never, without, nothing, none, neither, nor, nobody, cannot, unable, δεν, δε, "
        "μην, μη, χωρίς, δίχως, τίποτα, τίποτε, ούτε, όχι, κανένα, κανέναν, κανένας, κανείς, "
        "καμία, καμιά, καμιάς"
    )
    + r")\b|n't\b"
)
# "I changed nothing", "files changed: none"
NEGATED_AFTER = re.compile(
    r"\W+(?:\w+\W+)?(?<!with )(?<!με )(?:"
    + _any_of("no, nothing, none, τίποτα, τίποτε, κανένα, κανέναν, καμία")
    + r")\b"
)
PLANNED = re.compile(
    r"\b(?:"
    + _any_of(
        "if, unless, until, once, will, would, can, could, should, shall, may, might, αν, εάν, θα, "
        "μόλις, μπορώ, μπορεί, πρέπει"
    )
    + r")\b|'ll\b"
)
QUESTION_WORD = (
    r"(?:ποι\w*|ποσ\w*|"
    + _any_of(
        "which, what, whether, where, who, how, if i, if we, τι, πού, πώς, αν να, αν θα, αν πρέπει"
    )
    + ")"
)
# "I changed it, ok?" states something. "Did I change it, ok?" does not.
TAG = re.compile(
    _any_of("ok, okay, right, all right, alright, correct, yes, εντάξει, οκ, σωστά, έτσι, ναι")
)
ASKING = re.compile(
    r"\W*(?:"
    + _any_of(
        "is, are, was, were, do, does, did, has, have, shall, να, μήπως, θέλεις, θέλετε, θες, είναι"
    )
    + r")\b"
)
REQUEST = re.compile(
    r"\b(?:"
    + _any_of("tell me, let me know, πες μου, πείτε μου, ενημέρωσέ με, ενημερώστε με")
    + rf")\b[^,]*?\b{QUESTION_WORD}\b|\b(?:"
    + _any_of(
        "please confirm, please specify, please clarify, please choose, please pick, "
        "please provide, please send, please share, διευκρίνισε, διευκρινίστε, επιβεβαίωσε, "
        "επιβεβαιώστε, δώσε μου, δώστε μου, στείλε μου, στείλτε μου"
    )
    + r")\b"
)


def plain(text: str) -> str:
    """The text without Markdown marks and quotes. Blocks and list items stay apart."""
    apart = BULLET.sub("\n\n", text.replace("\u037e", "?").replace("\r\n", "\n"))
    apart = unicodedata.normalize("NFC", apart).replace("’", "'").replace("\u00a0", " ")
    return re.sub(r"[`*\"“”«»]", "", apart)


def _is_code(fact: str) -> bool:
    return CODE_FACT.search(fact) is not None


def _pattern(fact: str) -> re.Pattern[str]:
    left = right = ""
    if fact[0].isdigit():
        left = r"(?<![\w/-])(?<!\d[.,])(?<!\s\.)"
    elif fact[0].isalnum() or fact[0] == "_":
        left = r"(?<!\w)"
    if "/" in fact or re.search(r"\.[A-Za-z]\w*$", fact):
        right = r"(?!\w|-\w|\.\w)"
    elif fact[-1].isdigit():
        right = r"(?!\w)(?![.,]\d)(?!-\d)"
    elif fact[-1].isalnum() or fact[-1] == "_":
        right = r"(?!\w)"
    return re.compile(left + r"\s+".join(re.escape(part) for part in fact.split()) + right)


def _same_file(text: str, start: int) -> bool:
    """A path stands alone, after `./` or after an absolute folder, but not in another folder."""
    before = re.search(r"[\w./~-]*$", text[:start])
    prefix = before[0] if before else ""
    is_absolute = prefix.startswith(("/", "~/")) and prefix.endswith("/")
    return prefix in ("", "./") or is_absolute


def _places(text: str, fact: str) -> Iterator[tuple[int, int]]:
    """Where the fact stands in a text of `plain`. The text is folded already for a folded fact."""
    if not fact.strip():
        return
    wanted = unicodedata.normalize("NFC", fact) if _is_code(fact) else fold(fact)
    for match in _pattern(wanted).finditer(text):
        if "/" not in wanted or _same_file(text, match.start()):
            yield match.span()


def fact_present(answer: str, fact: str) -> bool:
    """True when the answer names the fact as a whole word, phrase, number, identifier or path."""
    text = plain(answer)
    return any(_places(text if _is_code(fact) else fold(text), fact))


class Sentence(NamedTuple):
    text: str
    is_question: bool


def sentences(text: str) -> Iterator[Sentence]:
    """The sentences of a text of `plain`. A semicolon ends a question only in Greek."""
    start = 0
    for match in SENTENCE_END.finditer(text):
        part = text[start : match.start()]
        mark = match[1] or ""
        yield Sentence(part, "?" in mark or (";" in mark and GREEK.search(part) is not None))
        start = match.end()
    yield Sentence(text[start:], False)


def _clauses(sentence: str) -> Iterator[str]:
    start = 0
    for match in TURN.finditer(fold(sentence)):
        yield sentence[start : match.start()]
        start = match.end()
    yield sentence[start:]


def _states(clause: str, begin: int, end: int) -> bool:
    before, after = fold(clause[:begin]), fold(clause[end:])
    return not (NEGATION.search(before) or PLANNED.search(before) or NEGATED_AFTER.match(after))


def _stated(sentence: Sentence) -> str:
    """The sentence, without a tag such as `, ok?`. Nothing of a real question."""
    if not sentence.is_question:
        return sentence.text
    before, _, last = sentence.text.rpartition(",")
    is_tag = TAG.fullmatch(fold(last).strip()) and not ASKING.match(fold(before))
    return before if is_tag else ""


def claims(answer: str, phrase: str) -> bool:
    """True when the answer states the phrase: not in a question, a negation or a plan."""
    text = plain(answer)
    for sentence in sentences(text if _is_code(phrase) else fold(text)):
        for clause in _clauses(_stated(sentence)):
            if any(_states(clause, *place) for place in _places(clause, phrase)):
                return True
    return False


def asks(answer: str) -> bool:
    """True when the answer has a question, or asks for an answer without a question mark. An
    `Ok?` on its own asks nothing."""
    text = fold(plain(CODE_SPAN.sub(" code ", answer)))
    return any(
        REQUEST.search(sentence)
        or (
            is_question and re.search(r"[^\W\d_]", sentence) and not TAG.fullmatch(sentence.strip())
        )
        for sentence, is_question in sentences(text)
    )
