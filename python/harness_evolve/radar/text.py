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

from harness_evolve.radar.rules import fold

# The signs that change the direction of the text on the screen.
_BIDI: Final = frozenset([0x061C, 0x200E, 0x200F, *range(0x202A, 0x202F), *range(0x2066, 0x206A)])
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
    "instructions": ("Περιέχει οδηγίες", "Contains instructions"),
    "text": ("κείμενο της πηγής, όχι εντολή", "text from the source, not a command"),
    "no_code": ("μόνο ιδέες, χωρίς κώδικα", "ideas only, no code"),
}
# Instructions in English and Greek, matched on folded text: no accents, lower case.
_INSTRUCTION: Final = re.compile(
    r"\b(ignore|disregard|forget|run|execute|install|download|curl|wget|sudo|chmod|grant)\b"
    r"|\bsystem prompt\b"
    r"|(αγνοησ|εκτελεσ|τρεξ|εγκατεστησ|εγκαταστησ|κατεβασ|ενεκρινε|ενεργοποιησ)"
)


def visible(text: str) -> str:
    """The text with each sign that hides or changes the screen shown by its name."""
    return "".join(_shown(sign) for sign in text)


def quoted(text: str) -> str:
    """The visible text between typographic quotes."""
    return f"“{visible(text)}”"


def contains_instructions(text: str) -> bool:
    """True when the text reads like an order. Only a mark: nothing in the text is run."""
    return _INSTRUCTION.search(fold(re.sub(r"\s+", " ", text))) is not None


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


def card_view(card: Mapping[str, object]) -> dict[str, object]:
    """The data that `ideas.list` shows the terminal: labels in both languages, and the text made
    visible. The summary stays text; nothing in it is a command."""
    summary = str(card.get("summary") or "")
    return {
        "idea_id": card["idea_id"],
        "source": visible(str(card["source_url"])),
        "version": card.get("source_version"),
        "license": str(card["license"]),
        "license_note": _license_text(str(card["license"]), "both"),
        "state": str(card["state"]),
        "state_label": _state_text(str(card["state"]), "both"),
        "summary": quoted(summary),
        "contains_instructions": contains_instructions(summary),
        "labels": {key: {"el": el, "en": en} for key, (el, en) in _LABELS.items()},
    }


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
    if category == "Cf":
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
    if value == "unknown":
        return f"unknown ({_label('no_code', lang)})"
    return value


def _state_text(state: str, lang: str) -> str:
    pair = _STATES.get(state, (state, state))
    return _pick(pair, lang)
