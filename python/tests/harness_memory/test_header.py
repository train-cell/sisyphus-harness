"""The header of a note: read as text, refused when it is broken, and changed without touching the
rest."""

from __future__ import annotations

from random import Random

import pytest
from harness_memory.errors import MemoryFailure
from harness_memory.vault import header


def test_a_header_is_read_as_text_and_nothing_is_guessed() -> None:
    head, body = header.split(
        "---\nAI: no\nid: 0123\nday: 2026-12-01\ntags: [α, 7]\n---\nσώμα\n---\n"
    )
    assert header.read(head) == {"ai": "no", "id": "0123", "day": "2026-12-01", "tags": ["α", "7"]}
    assert body == "σώμα\n---\n"


@pytest.mark.parametrize(
    "text",
    [
        "κείμενο χωρίς κεφαλίδα",
        "---\nid: x\nχωρίς τέλος",
        "---\nid: x\n  ai: false\n---\n",
        "---\nid: 'x\nai: false\n---\n",
        "---\nai: false\nai: true\n---\n",
        "---\nai: false\nAI: true\n---\n",
        "---\n- μια λίστα\n---\n",
        "---\n---\n",
        "---\na: &a [x, x]\nb: [*a, *a]\n---\n",
        "---\n? [ai]\n: false\n---\n",
        "---\nid: " + "[" * 5000 + "\n---\n",
        "---\n" + "x: y\n" * 5000 + "---\n",
        "---\nid: \x07\n---\n",
    ],
)
def test_a_broken_header_is_an_error_and_never_an_empty_one(text: str) -> None:
    with pytest.raises(MemoryFailure) as failure:
        header.read(header.split(text)[0])
    assert failure.value.code == "ERR_NOTE_HEADER"


def test_an_error_does_not_repeat_the_text_of_the_note() -> None:
    with pytest.raises(MemoryFailure) as failure:
        header.read("κωδικός: 'μυστικό9147\nid: [x")
    assert "μυστικό9147" not in str(failure.value)


def test_a_change_leaves_everything_else_as_a_person_wrote_it() -> None:
    text = (
        "---\n# δικό μου σχόλιο\nid:   note-1   # εδώ\ntags:\n  - α\n  - β\n\n"
        "valid_to: 2026-12-01\n"
        "aliases: {x: [1, 2]}\n---\n\nσώμα  \n"
    )
    changed = header.change(text, {"valid_to": None, "tags": ["γ: δ"], "sessions": ["s1", "s2"]})
    assert changed == (
        '---\n# δικό μου σχόλιο\nid:   note-1   # εδώ\ntags: ["γ: δ"]\n'
        'aliases: {x: [1, 2]}\nsessions: ["s1", "s2"]\n---\n\nσώμα  \n'
    )


def test_a_list_without_indentation_belongs_to_its_member() -> None:
    changed = header.change("---\ntags:\n- α\n- β\nid: x\n---\n", {"tags": ["γ"]})
    assert changed == '---\ntags: ["γ"]\nid: x\n---\n'


# Signs that mean something to YAML, to a line or to a program, beside letters of both languages.
SIGNS = (
    "αβγάΐςΣabcXYZ019 \t\n\r:#-?,[]{}&*!|>'\"%@`~\\/=.\0\x07\x1b\x7f\x85\xa0"
    "\u0301\u2028\u2029\ufeff\ufffe\ue000\U0001f600"
)


def _text(random: Random, most: int) -> str:
    return "".join(random.choices(SIGNS, k=random.randint(0, most)))


def test_whatever_is_written_is_read_back() -> None:
    random = Random(20261223)
    for _ in range(3000):
        title, body = _text(random, 40) or "τ", _text(random, 120)
        tags = [_text(random, 12) or "τ" for _ in range(random.randint(0, 4))]
        text = header.write(
            {"title": title, "tags": tags, "pinned": True, "confidence": 0.25}, body
        )
        head, rest = header.split(text.encode().decode())
        wanted: header.Header = {"title": title, "pinned": "true", "confidence": "0.25"}
        assert header.read(head) == ({**wanted, "tags": tags} if tags else wanted)
        assert rest == body


def test_no_text_breaks_the_reader() -> None:
    random = Random(7)
    taken = 0
    for _ in range(20000):
        try:
            header.read(header.split("---\n" + _text(random, 60) + "\n---\n")[0])
        except MemoryFailure as failure:
            assert failure.code == "ERR_NOTE_HEADER"
        else:
            taken += 1
    assert taken > 0, "some of them are headers"


def test_numbers_and_switches_are_written_as_yaml_writes_them() -> None:
    text = header.write({"confidence": 1, "other": 0.5, "none": 0, "pinned": True}, "x\n")
    assert "confidence: 1\nother: 0.5\nnone: 0\npinned: true\n" in text
