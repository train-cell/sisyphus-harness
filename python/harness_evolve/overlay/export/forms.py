"""One line of text in every other form in which a person could still read it.

A name can stand in a file as `%CE%93`, as base64, with a sign between its letters that nobody
sees, or with a Cyrillic letter that looks like a Latin one. Nobody has to have hidden it: a tool
that writes an address or a notebook does this by itself.
"""

from __future__ import annotations

import base64
import html
import re
import unicodedata
import urllib.parse
import zlib
from collections import deque
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from functools import partial
from typing import Final

from harness_dev.owner_words import skeleton

PERCENT, HTML, ESCAPES, MAIL = "percent", "html", "escapes", "mail"
BASE64, HEX, UNSEEN, ALIKE = "base64", "hex", "unseen", "look-alike"
SOUND, TWO_LINES, GLUED, TAGS, DOMAIN = "other-spelling", "two-lines", "glued", "tags", "domain"
MISREAD: Final = "misread"

# So much may be read of one line, in all its forms: this for each letter of it, and this much more.
# No text of a program comes near it. What is behind it nobody has read, and that is said.
_MOST_TIMES: Final = 60
_MOST_LETTERS: Final = 2_000_000
_EACH: Final = 200
_LARGEST_UNPACKED: Final = 1 << 20

_ESCAPE: Final = re.compile(
    r"(?P<bytes>(?:\\x[0-9a-fA-F]{2})+)|(?P<octal>(?:\\[0-3][0-7]{2})+)"
    r"|(?P<units>(?:\\u[0-9a-fA-F]{4})+)|\\[ux]\{(?P<braced>[0-9a-fA-F]{1,6})\}"
    r"|\\U(?P<long>[0-9a-fA-F]{8})|\\(?P<one>[nrt/\"'\\])"
)
_ONE: Final = {"n": "\n", "r": "\n", "t": "\t"}
# In small letters one of them alone is mostly the beginning of a word: `x=abc`.
_MAIL: Final = re.compile(r"(?:=[0-9A-F]{2})+|(?:=[0-9a-fA-F]{2}){2,}")
# RTF writes a letter as a number, with a sign behind it for programs that do not know it.
_RTF: Final = re.compile(
    r"(?P<units>(?:\\u-?[1-9]\d{1,4}(?: ?\?| ?\\'[0-9a-fA-F]{2}| )?)+)"
    r"|(?P<bytes>(?:\\'[0-9a-fA-F]{2}){2,})"
)
_RTF_WORD: Final = re.compile(r"\\[a-z]{1,20}-?\d{0,5} ?")
_CSS: Final = re.compile(r"(?:\\[0-9a-fA-F]{2,6} ?){3,}")
# An accent or a letter of LaTeX, as a list of books writes them, `M{\"u}ller` and `Wei{\ss}`, and a
# place where a word may be cut. The accent goes: nobody looks for one.
_TEX: Final = re.compile(
    r"\{?\\(?:(?P<letter>ss|ae|oe|aa|AE|OE|AA|[oOlLij])(?![a-zA-Z])(?:\{\}|[ ])?"
    r"|(?:[\"'`^~=.]|[uvHcdbkrt](?=[ {]))[ ]?\{?\\?(?P<under>[^\W\d_])\}?|-)\}?"
)
_TEX_LETTERS: Final = {"ss": "ss", "o": "ø", "O": "Ø", "l": "ł", "L": "Ł", "aa": "å", "AA": "Å"}
_AT: Final = re.compile(r"\s*[\[(]\s*(?:at|παπάκι)\s*[\])]\s*", re.IGNORECASE)
_DOT: Final = re.compile(r"\s*[\[(]\s*(?:dot|τελεία)\s*[\])]\s*", re.IGNORECASE)
_PERCENT_U: Final = re.compile(r"(?:%u[0-9a-fA-F]{4})+")
_DOMAIN: Final = re.compile(r"xn--([a-z0-9-]+)", re.IGNORECASE)
# What becomes of Greek when a program has read it with the letters of the West: `Ê`, or `Îš`.
_WEST: Final = re.compile(
    "[\x80-\xff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2013-\u203a\u20ac\u2122]{4,}"
)
# The same with the Greek ones: `Ξ±`. Every second letter is one of these two.
_GREEK_TWICE: Final = re.compile("(?:[\u039e\u039f][^ \\n]){4,}")
# With one of these another word begins. The others can stand in the middle of a word.
_TAG_BETWEEN: Final = re.compile(
    r"</?(?:\w+:)?(?:p|div|t[dhr]|table|li|[uo]l|h[1-6]|br|tab|si|c|row|text|section|article|option"
    r"|title|desc|entry|item)(?=[\s/>])[^<>]*>",
    re.IGNORECASE,
)
_TAG: Final = re.compile(r"</?[a-zA-Z!?][^<>]*>")
# Marks of Markdown between two letters.
_MARK: Final = re.compile(r"(?<=[^\W_])(?:\*{1,3}|_{2}|~~|`)(?=[^\W_])")
# What a terminal reads as a colour.
_COLOUR: Final = re.compile("\x1b\\[[0-9;:]*m")
_BASE64: Final = re.compile(r"[A-Za-z0-9+/_-]{8,}={0,2}")
# A database writes `0x` or `\x` before it.
_HEX: Final = re.compile(
    r"(?<![0-9a-zA-Z])(?:0x|\\+x)?((?:[0-9a-f]{2}){5,})(?![0-9a-zA-Z])", re.IGNORECASE
)
# The end of a line in the middle of it, as a program writes it into one text.
_WRAPPED: Final = re.compile(r"(?<=[A-Za-z0-9+/_-]{16})(?:(?:\\+r)?\\+n|\r?\n)(?=[A-Za-z0-9+/_=-])")
# A line of it can begin with `/` or `+`, so these count as its frame only with a space behind them.
_FRAME: Final = r"[\s\"'#*>|,]*(?:(?:\+|//+)\s+[\s\"']*)?"
_BLOCK: Final = re.compile(
    rf"{_FRAME}([A-Za-z0-9+/_-]{{16,}}={{0,2}})(?:(?:\\+r)?\\+n)?[\s\"',\\+]*"
)
# It can begin behind something else, `src="data:image/png;base64,iVBOR…`, and end before it.
_FIRST_OF_BLOCK: Final = re.compile(r"(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_]{16,}$")
_LAST_OF_BLOCK: Final = re.compile(
    rf"{_FRAME}(?!--)([A-Za-z0-9+/_-]+={{0,2}})(?![A-Za-z0-9+/_=-]).*"
)
# What stands at the end of a line, and at the beginning of the next one, when a text goes on.
_LINE_END: Final = re.compile(r"[\s\"'\\+=\-\u00ad\u2010]*$")
# A line of a mail that goes on in the next one.
_GOES_ON: Final = re.compile(r"=[ \t]*$")
_LINE_START: Final = re.compile(r"^[\s\"'#*>/|+]*")

# Letters that look like a Latin one, by their small or large form.
_LOOKS_LATIN: Final = str.maketrans(
    {
        **dict(zip("аеорсухіјѕһԁԛԝӏ", "aeopcyxijshdqwl", strict=True)),
        **dict(zip("АВЕКМНОРСТУХІЈЅԌПГ", "ABEKMHOPCTYXIJSGPG", strict=True)),
        **dict(zip("αεικνορτυχωςγη", "aeikvoptuxwsyn", strict=True)),
        **dict(zip("ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ", "ABEZHIKMNOPTYX", strict=True)),
        **dict(zip("ıɑɡⅼ|", "iagll", strict=True)),
    }
)
_LOOKS_GREEK: Final = str.maketrans(
    {
        **dict(zip("aeikvoptuxwsyn", "αεικνορτυχωςγη", strict=True)),
        **dict(zip("ABEZHIKMNOPTYX", "ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ", strict=True)),
        **dict(zip("аеорсухі", "αεορςυχι", strict=True)),
        **dict(zip("АВЕКМНОРТУХІ", "ΑΒΕΚΜΗΟΡΤΥΧΙ", strict=True)),
    }
)
_DIGITS: Final = str.maketrans("013457", "oieast")
_DIGITS_WITH_L: Final = str.maketrans("013457", "oleast")
_WORD: Final = re.compile(r"[^\W_]{3,}")

# Spellings of one sound, in the letters that `skeleton` leaves.
_SOUNDS: Final = tuple(
    (re.compile(old), new)
    for old, new in (
        ("ph", "f"),
        # In a passport of an older kind: `Dhimitriou`, `Georghiou`.
        ("([dg])h", r"\1"),
        # An `e` for `η` or `οι`: so these are written on Cyprus and in America.
        ("demetr", "dimitr"),
        ("soter", "sotir"),
        ("gregor(?!ian)", "grigor"),
        (r"(?<=[ai]d)es(?![^\W_])", "is"),
        ("([ck])lerid", r"\1lirid"),
        (r"(?<![^\W_])h?eli(?=ad|op)", "ili"),
        (r"(?<![^\W_])(?:he|i)ra[ck]le", "irakle"),
        # `Economou` and `Economides`, and not the economy.
        (r"(?<![^\W_])(?:oe|e|i)[ck]onom(?=o[uyp]|id|ak|ea)", "oikonom"),
        # `Hadjis` and `Hatzis`.
        ("d[zj]|tj", "tz"),
        # `ευ` and `αυ`: a passport has `Eftychia` and `Evangelia`, and people type `eu` and `ey`.
        # Before a vowel `ay` is `αγι`: `Karayannis`.
        ("(e)[vfuy]|(a)(?:[vfu]|y(?![aeiouy]))", r"\1\2v"),
        ("ks", "x"),
        ("[ck]h", "h"),
        ("o[uy]", "u"),
        ("ai", "e"),
        ("[eouyg]i", "i"),
        ("[jy]", "i"),
        ("w", "o"),
        # `Λάμπρου` is `Lambrou` in most passports.
        ("m[pb]", "b"),
        ("n[td]", "d"),
        ("[gn][gkq]", "g"),
        ("v", "b"),
        ("[cq]", "k"),
        (r"(\w)\1+", r"\1"),
    )
)


@dataclass(frozen=True, slots=True)
class Form:
    text: str
    # How it was found, the last step at the end. Empty: as it stands there.
    how: tuple[str, ...] = ()
    # There would be more, and nobody has read it.
    is_cut: bool = False


@dataclass(frozen=True, slots=True)
class Lines:
    """What stands on one line, or goes on over more of them. The numbers begin at 1."""

    first: int
    last: int
    text: str
    # Two lines as if they were one, by a guess.
    is_guess: bool = False
    # The line on which the block begins that it is, or in which it stands. One block can come in
    # more ways: with the line before it and with the one below it, or without.
    block: int = 0


def lines_of(text: str) -> Iterator[Lines]:
    """Every line, every two that follow each other, every block of base64, and every line of a mail
    that was cut into more of them."""
    lines = text.splitlines()
    blocks = list(_blocks(lines))
    inside = {number: one.block for one in blocks for number in range(one.first, one.last + 1)}
    for number, line in enumerate(lines, start=1):
        yield Lines(number, number, line, block=inside.get(number, 0))
        if number < len(lines) and line.strip() and lines[number].strip():
            before = _LINE_END.sub("", line)[-_NEAR:]
            after = _LINE_START.sub("", lines[number])[:_NEAR]
            yield Lines(number, number + 1, before + after, True)
            yield Lines(number, number + 1, f"{before} {after}", True)
    yield from blocks
    yield from _cut_ones(lines)


_NEAR: Final = 200


def _blocks(lines: list[str]) -> Iterator[Lines]:
    first, pieces = 0, list[str]()
    # What the line before it ends with: only a word, or the first piece of it.
    head = ""
    for number, line in enumerate([*lines, ""], start=1):
        if found := _BLOCK.fullmatch(line):
            first = first if pieces else number
            pieces.append(found[1])
            continue
        if pieces:
            # The last one is mostly shorter. It can also be a word that stands below.
            last = _LAST_OF_BLOCK.fullmatch(line)
            for end, until in (("", number - 1), *([(last[1], number)] if last else [])):
                if until > first:
                    yield Lines(first, until, "".join([*pieces, end]), block=first)
                if head:
                    whole = "".join([head, *pieces, end])
                    yield Lines(first - 1, until, whole, block=first)
        begins, pieces = _FIRST_OF_BLOCK.search(line), []
        head = begins[0] if begins else ""


def _cut_ones(lines: list[str]) -> Iterator[Lines]:
    first, pieces = 0, list[str]()
    for number, line in enumerate([*lines, ""], start=1):
        first = first if pieces else number
        if found := _GOES_ON.search(line):
            pieces.append(line[: found.start()])
            continue
        # Two of them are read as every other two.
        if len(pieces) > 1:
            yield Lines(first, min(number, len(lines)), "".join([*pieces, line]))
        pieces = []


class Room:
    """How much may be read of a text in all its forms together. `letters`: so many it has."""

    def __init__(self, letters: int) -> None:
        self._left = _MOST_TIMES * letters + _MOST_LETTERS

    def has(self, letters: int) -> bool:
        self._left -= letters + _EACH
        return self._left >= 0


def forms_of(text: str, room: Room | None = None) -> Iterator[Form]:
    """The text itself first, and then what every way to write it differently leads to. Each way
    makes a text shorter or leaves it as it is, so this ends. The ways are as many as the sets of
    those that find something, so a long text is not read as a whole in each of them: only a piece
    of it is, and that has few. `room`: for whoever asks for many texts that belong together."""
    yield Form(text)
    left = Room(len(text)) if room is None else room
    seen = {text}
    # What a person reads of a page is the one way that joins what stands far apart.
    wholes = [Form(text), *(_changed(Form(text), seen, _tags, TAGS) if len(text) > _LONG else ())]
    yield from wholes[1:]
    for whole in wholes:
        for piece in _pieces_of(whole.text):
            for form in _all_from(Form(piece, whole.how), seen, left):
                yield form
                if form.is_cut:
                    return


def _all_from(first: Form, seen: set[str], room: Room) -> Iterator[Form]:
    waiting = deque([first])
    while waiting:
        form = waiting.popleft()
        for how, reads in _WAYS:
            for found in _changed(form, seen, reads, how):
                if not room.has(len(found.text)):
                    yield Form("", found.how, is_cut=True)
                    return
                yield found
                waiting.append(found)


def _changed(
    form: Form, seen: set[str], reads: Callable[[str], Iterable[str]], how: str
) -> Iterator[Form]:
    for other in reads(form.text):
        if other not in seen and other.strip():
            seen.add(other)
            yield Form(other, (*form.how, how))


# A longer text is read in pieces of about this size, and each has so much of the one before it: a
# name with ten letters for each of its own has room in that.
_LONG: Final = 2_000
_SHARED: Final = 600
# Where a piece can end. No way to write a letter differently has one of these in it, and neither
# has base64, so a file in the middle of a line stays whole.
_BORDER: Final = re.compile(r"[\s,(){}\[\]\"'`<>|!?]")


def _pieces_of(text: str) -> Iterator[str]:
    start = 0
    while len(text) - start > _LONG:
        border = _BORDER.search(text, start + _LONG)
        if border is None:
            break
        end = border.end()
        yield text[start:end]
        before = [one.end() for one in _BORDER.finditer(text, start + 1, end - _SHARED)]
        start = before[-1] if before else end - _SHARED
    yield text[start:]


def alike(text: str) -> Iterator[str]:
    """Words with letters of two alphabets, or with digits for letters, in one alphabet. Nobody
    reads it further: such a text says something only when it is a word that is looked for."""
    if not text.isascii():
        yield text.translate(_LOOKS_LATIN)
        yield _WORD.sub(_in_greek, text)
    if _HAS_BOTH.search(text):
        for digits in (_DIGITS, _DIGITS_WITH_L):
            yield _WORD.sub(partial(_in_letters, digits), text)


_HAS_BOTH: Final = re.compile(r"[^\W\d_][013457]|[013457][^\W\d_]")


def _in_greek(word: re.Match[str]) -> str:
    text = word[0]
    is_mixed = any(letter.isascii() for letter in text) or any("Ѐ" <= one <= "ӿ" for one in text)
    has_greek = any("\u0370" <= letter <= "\u03ff" for letter in text)
    return text.translate(_LOOKS_GREEK) if is_mixed and has_greek else text


def _in_letters(digits: dict[int, int], found: re.Match[str]) -> str:
    # A number stays one, also with a unit behind it.
    word = found[0]
    letters = sum(letter.isalpha() for letter in word)
    return word.translate(digits) if letters * 2 > len(word) else word


# Between a letter and a number, and before a capital letter inside of a word.
_SMALL, _LARGE = "a-zß-öø-ÿ\u0390\u03ac-\u03ce", "A-ZÀ-ÖØ-Þ\u0386\u0388-\u038f\u0391-\u03ab"
_SEAM: Final = re.compile(
    rf"(?<=[{_SMALL}])(?=[{_LARGE}])|(?<=[{_LARGE}])(?=[{_LARGE}][{_SMALL}])"
    r"|(?<=[^\W\d_])(?=\d)|(?<=\d)(?=[^\W\d_])"
)


def parted(text: str) -> str | None:
    """`myBackup2026` as `my Backup 2026`. None when there is nothing like that in it."""
    apart = _SEAM.sub(" ", text)
    return apart if apart != text else None


def plain_of(text: str) -> str:
    """The same as `skeleton`, and quickly for the most common text."""
    return text.casefold() if text.isascii() else skeleton(text)


def sound(text: str) -> str:
    """How it sounds, roughly: `Γιάννης`, `Giannis`, `Yiannis` and `Yannis` are the same."""
    return sound_of(skeleton(text))


def sound_of(said: str) -> str:
    """The same for a text that is in the letters of `skeleton` already."""
    for old, new in _SOUNDS:
        said = old.sub(new, said)
    return said


# ---------- the ways ----------


def _percent(text: str) -> Iterable[str]:
    if "%" not in text:
        return
    found = urllib.parse.unquote(text)
    yield found
    if "+" in text:
        yield urllib.parse.unquote_plus(text)
    if "\ufffd" in found:
        yield urllib.parse.unquote(text, encoding="cp1253")
    if "%u" in text:
        yield _PERCENT_U.sub(lambda one: _units(one[0].replace("%u", "")), text)


def _html(text: str) -> Iterable[str]:
    if "&" in text:
        yield html.unescape(text)


def _tags(text: str) -> Iterable[str]:
    """What a person reads of a page or a document: a word can go over a tag, `Pa<b>pa</b>s`."""
    if "<" in text:
        yield _TAG.sub("", _TAG_BETWEEN.sub(" ", text))
    if _MARK.search(text):
        yield _MARK.sub("", text)
    if "\x1b" in text:
        yield _COLOUR.sub("", text)


def _escapes(text: str) -> Iterable[str]:
    if "\\" not in text:
        return
    for old in ("latin-1", "cp1253"):
        yield _ESCAPE.sub(partial(_escaped, old), text)
    if _TEX.search(text):
        yield _TEX.sub(_from_tex, text)
    if _RTF.search(text):
        yield _RTF_WORD.sub("", _RTF.sub(_from_rtf, text))
    if _CSS.search(text):
        yield _CSS.sub(
            lambda found: "".join(_letter(int(one, 16)) for one in found[0].split("\\")[1:]), text
        )


def _escaped(old: str, found: re.Match[str]) -> str:
    if one := found["one"]:
        return _ONE.get(one, one)
    if number := found["braced"] or found["long"]:
        return _letter(int(number, 16))
    if units := found["units"]:
        return _units(units.replace("\\u", ""))
    if octal := found["octal"]:
        return _letters(bytes(int(part, 8) for part in octal.split("\\")[1:]), old)
    return _letters(bytes.fromhex(found["bytes"].replace("\\x", "")), old)


def _from_tex(found: re.Match[str]) -> str:
    if letter := found["letter"]:
        return _TEX_LETTERS.get(letter, letter)
    return found["under"] or ""


def _from_rtf(found: re.Match[str]) -> str:
    if plain := found["bytes"]:
        return bytes.fromhex(plain.replace("\\'", "")).decode("cp1253", "replace")
    numbers = re.findall(r"\\u(-?\d+)", found["units"])
    return _units("".join(f"{int(one) % 0x10000:04x}" for one in numbers))


def _units(numbers: str) -> str:
    """Two of them can be one letter."""
    return bytes.fromhex(numbers).decode("utf-16-be", "replace")


def _letter(number: int) -> str:
    return chr(number) if number < 0x110000 and not 0xD800 <= number < 0xE000 else "\ufffd"


def _letters(data: bytes, old: str) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode(old, "replace")


def _mail(text: str) -> Iterable[str]:
    if _AT.search(text):
        # `name [at] example [dot] org` is written for people, and they can read it.
        yield _DOT.sub(".", _AT.sub("@", text))
    if "=" not in text:
        return
    for old in ("latin-1", "cp1253"):
        found = _MAIL.sub(partial(_from_mail, old), text)
        yield found
        if "=?" in text:
            # In the header of a mail `_` is a space.
            yield found.replace("_", " ")


def _from_mail(old: str, found: re.Match[str]) -> str:
    return _letters(bytes.fromhex(found[0].replace("=", "")), old)


def _misread(text: str) -> Iterable[str]:
    """Greek that somebody has saved with the letters of another alphabet by mistake."""
    if _WEST.search(text):
        for meant in ("utf-8", "cp1253"):
            yield _WEST.sub(partial(_read_as, "cp1252", meant), text)
    if _GREEK_TWICE.search(text):
        yield _GREEK_TWICE.sub(partial(_read_as, "cp1253", "utf-8"), text)


def _read_as(wrong: str, meant: str, found: re.Match[str]) -> str:
    """Some bytes have no letter there, and a program keeps their number."""
    data = b"".join(
        bytes([ord(one)]) if "\x80" <= one < "\xa0" else one.encode(wrong, "replace")
        for one in found[0]
    )
    return data.decode(meant, "replace")


def _domain(text: str) -> Iterable[str]:
    """A name in the address of a site, when it is not in Latin letters."""
    if "xn--" in text.casefold():
        yield _DOMAIN.sub(_from_domain, text)


def _from_domain(found: re.Match[str]) -> str:
    try:
        return found[1].encode().decode("punycode")
    except (UnicodeError, ValueError, OverflowError):
        return found[0]


def _base64(text: str) -> Iterable[str]:
    for data in base64_in(text):
        said = readable(data) or readable(_unpacked(data))
        if said is not None:
            yield said


def base64_in(text: str) -> Iterator[bytes]:
    for said in _unwrapped(text):
        for piece in _BASE64.findall(said):
            plain = piece.rstrip("=")
            yield _from_base64(plain)
            # `https://example.org/view/aGVsbG8`: only the last part of such a way is base64.
            parts = re.split(r"[/_-]", plain)
            if 1 < len(parts) <= _MOST_PARTS:
                yield from (_from_base64(part) for part in parts if len(part) >= _SHORTEST_PIECE)


def hex_in(text: str) -> Iterator[bytes]:
    for said in _unwrapped(text):
        yield from map(bytes.fromhex, _HEX.findall(said))


def _unwrapped(text: str) -> Iterable[str]:
    return dict.fromkeys((text, _WRAPPED.sub("", text)))


_SHORTEST_PIECE: Final = 8
_MOST_PARTS: Final = 12


def _from_base64(letters: str) -> bytes:
    """One letter too many at the end belongs to something else."""
    whole = letters[: len(letters) - 1] if len(letters) % 4 == 1 else letters
    plain = whole.replace("-", "+").replace("_", "/")
    return base64.b64decode(plain + "=" * (-len(plain) % 4))


def _unpacked(data: bytes) -> bytes:
    """A diagram in a link is packed first, by most programs without a head."""
    if len(data) >= _SHORTEST_PACKED:
        for bits in (zlib.MAX_WBITS, -zlib.MAX_WBITS):
            opened = zlib.decompressobj(bits)
            try:
                said = opened.decompress(data, _LARGEST_UNPACKED)
            except zlib.error:
                continue  # intentionally ignored: it is not packed like this
            if opened.eof:
                return said
    return b""


_SHORTEST_PACKED: Final = 12


def _hex(text: str) -> Iterable[str]:
    return [said for data in hex_in(text) if (said := readable(data))]


def readable(data: bytes) -> str | None:
    """A text that somebody has written. Chance makes one of a few bytes, but not of a word."""
    for text in (_in_utf_8(data), _in_utf_16(data)):
        if text is not None and len(text) >= 4:
            odd = sum(not (one.isprintable() or one in "\n\r\t") for one in text)
            if odd * 20 <= len(text):
                return text
    return None


def _in_utf_8(data: bytes) -> str | None:
    """A letter at either end can be cut in two."""
    start = next((at for at, one in enumerate(data[:4]) if one & 0xC0 != 0x80), 0)
    for end in range(len(data), max(len(data) - 4, start), -1):
        try:
            return data[start:end].decode("utf-8")
        except UnicodeDecodeError as problem:
            if start + problem.start < len(data) - 4:
                return None
    return None


def _in_utf_16(data: bytes) -> str | None:
    """Two bytes of chance are nearly always a letter, and mostly a Chinese one."""
    try:
        text = data.decode("utf-16-le")
    except UnicodeDecodeError:
        return None
    return text if sum(one < "\u0600" for one in text) * 10 >= len(text) * 7 else None


def _seen(text: str) -> Iterable[str]:
    """Without what nobody sees, and with every letter in its usual form."""
    if not text.isascii():
        usual = unicodedata.normalize("NFKC", text)
        yield "".join(one for one in usual if not _is_unseen(one))


def _is_unseen(letter: str) -> bool:
    return unicodedata.category(letter) in ("Cf", "Mn", "Me") or letter in _EMPTY


# Letters by their kind, but they are drawn as nothing.
_EMPTY: Final = "\u115f\u1160\u3164\uffa0\u2800"

_WAYS: Final[tuple[tuple[str, Callable[[str], Iterable[str]]], ...]] = (
    (UNSEEN, _seen),
    (MISREAD, _misread),
    (PERCENT, _percent),
    (HTML, _html),
    (TAGS, _tags),
    (ESCAPES, _escapes),
    (MAIL, _mail),
    (DOMAIN, _domain),
    (BASE64, _base64),
    (HEX, _hex),
)
