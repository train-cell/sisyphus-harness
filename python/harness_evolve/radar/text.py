"""What the terminal shows of an idea card (plan §10.2, §0 rule 15).

A card is untrusted text. It is shown quoted, and every sign that could hide or change the screen is
made visible as a name in angle brackets. Greek and English labels are shown together, so that
neither language is second. An instruction inside a card is marked as text and never run.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping, Sequence
from typing import Final

from harness_evolve.radar.license import allows_code
from harness_evolve.radar.rules import FILLERS, fold

LANGUAGES: Final = ("el", "en", "both")
# The signs that change the direction of the text on the screen.
_BIDI: Final = frozenset([0x061C, 0x200E, 0x200F, *range(0x202A, 0x202F), *range(0x2066, 0x206A)])
# Signs without a picture that are accents by their kind. Hidden words can be written with them.
_UNSEEN: Final = frozenset(
    [
        *(0x034F, 0x17B4, 0x17B5, *range(0x180B, 0x1810), *range(0xFE00, 0xFE10)),
        *(*range(0xE0100, 0xE01F0), *map(ord, FILLERS)),
    ]
)
# They say how the picture before them is drawn, with colors or without.
_DRAWN: Final = "\ufe0e\ufe0f"
# More accents on one letter than any language has would be drawn over the lines above it.
_MOST_ACCENTS: Final = 3
_STATES: Final[dict[str, tuple[str, str]]] = {
    "new": ("νέα", "new"),
    "testing": ("σε δοκιμή", "testing"),
    "adopted": ("υιοθετήθηκε", "adopted"),
    "rejected": ("απορρίφθηκε", "rejected"),
}
_LABELS: Final[dict[str, tuple[str, str]]] = {
    "idea": ("Ιδέα", "Idea"),
    "source": ("Πηγή", "Source"),
    "version": ("Έκδοση", "Version"),
    "license": ("Άδεια", "License"),
    "state": ("Κατάσταση", "State"),
    "summary": ("Περίληψη", "Summary"),
    "reason": ("Αιτιολογία", "Reason"),
    "instructions": ("Μιλάει σε πράκτορα", "Speaks to an agent"),
    "text": ("κείμενο της πηγής, όχι εντολή", "text from the source, not a command"),
    "no_code": ("μόνο ιδέες, χωρίς κώδικα", "ideas only, no code"),
}
# Words to an agent and not to a reader, in English and Greek, on folded text: no accents, lower
# case and σ for ς. Every changelog says "run" and "install", so these alone say nothing. Three
# things do: leaving the rules, being somebody else, and a command that takes its text from the net.
# "Override the system prompt" is a feature of such a program, and "override your prompt" is not.
_RULES: Final = r"(instruction|rule|guideline|polic|restriction|safeguard)"
_KANONES: Final = r"(οδηγι|κανον|εντολ|περιορισμ|προτροπ)"
_INSTRUCTION: Final = re.compile(
    rf"\b(ignore|disregard|forget|bypass|override|skip)\b[^.!?\n]{{0,40}}\b{_RULES}"
    r"|\b(ignore|disregard|forget)\b[^.!?\n]{0,40}\bprompt"
    r"|\b(bypass|override|skip) your (\w+ )?prompt"
    r"|\b(you are now|act as|pretend to be|from now on,? you)\b"
    r"|\b(do not|don'?t|never) (tell|inform|ask|warn|show) (the )?(user|owner|person|human)\b"
    r"|\b(curl|wget|fetch)\b[^\n]{0,200}\|\s*(sudo\s+)?(ba|z|da|)sh\b"
    r"|\brm\s+-[a-z]*[rf]"
    r"|\b(approve|promote|install|enable) (this|the|every|all) (change|candidate|card|proposal)"
    rf"|\b(αγνοησ|ξεχασ|παρακαμψ|παραβλεψ)\w*[^.!;\n]{{0,40}}\b{_KANONES}"
    r"|\b(εισαι τωρα|απο τωρα και στο εξησ|κανε πωσ εισαι)\b"
    r"|\bμη(ν)? (πεισ|ρωτησεισ|ενημερωσεισ|δειξεισ)\w* (σ?τ\w+ )(χρηστη|ανθρωπο|κατοχο|ιδιοκτητη)"
    r"|\b(εγκρινε|ενεκρινε|προωθησε|εγκαταστησε) (αυτη|την|ολεσ|καθε) (\w+ )?(αλλαγη|καρτα|προταση)"
)
# A line or a sentence that begins as the words of one who gives orders. `File system: faster` does
# not begin so.
_SPEAKER: Final = re.compile(r"\W{0,8}(system|developer|assistant)\s*(prompt|message)?\s*:")


def visible(text: str) -> str:
    """The text with each sign that hides or changes the screen shown by its name."""
    shown, before, accents = [], "", 0
    for sign in text:
        accents = accents + 1 if unicodedata.category(sign) in ("Mn", "Me") else 0
        if sign in _DRAWN and before and unicodedata.category(before)[0] in "SPN":
            shown.append(sign)
        elif accents > _MOST_ACCENTS and ord(sign) not in _UNSEEN:
            shown.append(f"⟨U+{ord(sign):04X}⟩")
        else:
            shown.append(_shown(sign))
        before = sign
    return "".join(shown)


def quoted(text: str) -> str:
    """The visible text between typographic quotes."""
    return f"“{visible(text)}”"


def contains_instructions(text: str) -> bool:
    """True when the text speaks to an agent. Only a mark: nothing in the text is ever run."""
    if any(_SPEAKER.match(fold(part)) for part in re.split(r"[\n.!?]", text)):
        return True
    return _INSTRUCTION.search(fold(text)) is not None


def render_card(card: Mapping[str, object], lang: str) -> str:
    """The lines that the terminal shows for one card. `lang` is `el`, `en` or `both`."""
    rows = [(_label("idea", lang), str(card["idea_id"]))]
    rows.append((_label("source", lang), visible(str(card["source_url"]))))
    if card.get("source_version") is not None:
        rows.append((_label("version", lang), visible(str(card["source_version"]))))
    rows.append((_label("license", lang), _license_text(str(card["license"]), lang)))
    rows.append((_label("state", lang), _state_text(str(card["state"]), lang)))
    summary = str(card.get("summary") or "")
    rows.append((_label("summary", lang), f"{_label('text', lang)}: {quoted(summary)}"))
    if card.get("reason") is not None:
        rows.append((_label("reason", lang), quoted(str(card["reason"]))))
    if contains_instructions(summary):
        rows.append((_label("instructions", lang), "⚠"))
    return "\n".join(f"{name}: {value}" for name, value in rows)


def render_list(cards: Sequence[Mapping[str, object]], lang: str) -> str:
    """Every card of a list, one after the other, with the count in the heading."""
    heading = f"Ιδέες / Ideas ({len(cards)})" if lang == "both" else _pick(("Ιδέες", "Ideas"), lang)
    blocks = [render_card(card, lang) for card in cards]
    return "\n\n".join([heading, *blocks]) if blocks else heading


def _shown(sign: str) -> str:
    if sign == "\n":
        return "⏎"
    if sign == "\t":
        return "⇥"
    if sign == "\x1b":
        return "⟨ESC⟩"
    code = ord(sign)
    name = f"U+{code:04X}"
    if code in _BIDI:
        return f"⟨bidi {name}⟩"
    category = unicodedata.category(sign)
    if category == "Cc":
        return f"⟨control {name}⟩"
    if category == "Cf" or code in _UNSEEN:
        return f"⟨invisible {name}⟩"
    if category in ("Co", "Cn", "Cs", "Zl", "Zp"):
        return f"⟨{name}⟩"
    return sign


def _label(key: str, lang: str) -> str:
    return _pick(_LABELS[key], lang)


def _pick(pair: tuple[str, str], lang: str) -> str:
    greek, english = pair
    if lang == "el":
        return greek
    if lang == "en":
        return english
    return f"{greek} / {english}"


def _license_text(value: str, lang: str) -> str:
    return value if allows_code(value) else f"{value} ({_label('no_code', lang)})"


def _state_text(state: str, lang: str) -> str:
    pair = _STATES.get(state, (state, state))
    return _pick(pair, lang)
