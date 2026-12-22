"""What counts as a secret or as personal data in one line of text (plan §0 rule 7, §16.1)."""

from __future__ import annotations

import math
import re
from collections.abc import Iterator

SECRET_RULES: dict[str, re.Pattern[str]] = {
    "private-key": re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----"),
    "age-key": re.compile(r"\bAGE-SECRET-KEY-1[0-9A-Z]{50,}"),
    "aws-access-key": re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    "github-token": re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})"),
    "gitlab-token": re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}"),
    "slack-token": re.compile(r"\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}"),
    "slack-webhook": re.compile(r"hooks\.slack\.com/services/T\w{6,}/B\w{6,}/\w{16,}"),
    "discord-webhook": re.compile(r"discord(?:app)?\.com/api/webhooks/\d{15,}/[\w-]{40,}"),
    "telegram-token": re.compile(r"(?<!\d)\d{8,10}:AA[A-Za-z0-9_-]{32,34}(?![\w-])"),
    "anthropic-key": re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}"),
    "openai-key": re.compile(r"\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}"),
    "model-provider-key": re.compile(r"\b(?:gsk_|xai-)[A-Za-z0-9]{40,}"),
    "google-api-key": re.compile(r"\bAIza[0-9A-Za-z_-]{35}"),
    "google-client-secret": re.compile(r"\bGOCSPX-[A-Za-z0-9_-]{20,}"),
    "npm-token": re.compile(r"\bnpm_[A-Za-z0-9]{36}\b"),
    "huggingface-token": re.compile(r"\bhf_[A-Za-z0-9]{30,}"),
    "stripe-key": re.compile(r"\b[rs]k_live_[A-Za-z0-9]{20,}"),
    "json-web-token": re.compile(
        r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
    ),
    "basic-auth-url": re.compile(
        r"\b[a-z][a-z0-9+.-]{1,20}://[^\s/:@\"'`<>{}$]*:[^\s/@\"'`<>{}$]{3,}@"
    ),
}
SECRET_NAME = (
    r"(?:api[_-]?key|secret|passw(?:or)?d|passphrase|token|credential|private[_-]?key|"
    r"access[_-]?key)(?P<tail>[\w-]{0,40})"
)
SECRET_VALUE = r"(?P<value>[A-Za-z0-9+/_\-=.~]{20,})"
# name = "value", "name": "value", name: str = "value", name => 'value'
QUOTED_SECRET = re.compile(
    rf"(?i){SECRET_NAME}[\"'`]?\]?\s*(?::\s*[\w.|\[\] ]{{1,40}}=|:=|=>|={{1,3}}|:)\s*"
    rf"[rbf]?[\"'`]{SECRET_VALUE}[\"'`]"
)
# NAME=value in a shell or .env file, name: value in YAML. The value must end the line.
PLAIN_SECRET = re.compile(
    rf"(?i)^\s*(?:(?:export|set|env|-e|-)\s+)*[\w.-]{{0,60}}?{SECRET_NAME}\s*[:=]\s*"
    rf"{SECRET_VALUE}\s*(?:#.*)?$"
)
BEARER_SECRET = re.compile(rf"(?i)\bbearer\s+{SECRET_VALUE}")
DIGEST_NAME = re.compile(r"(?i)(?:hash|sha\d*|digest|fingerprint|checksum)$")

HOME_PATH = re.compile(
    r"(?:(?:/|\\/)(?:Users|home)(?:/|\\/)|[A-Za-z]:\\{1,2}Users\\{1,2})([\w.-]+)"
)
# Some tools name a folder after a whole path: -Users-example-project.
DASHED_HOME_PATH = re.compile(r"(?<![\w-])-Users-([^\W_]+)")

EMAIL = re.compile(
    r"(?<![\w.+-])(\w[\w.+-]*)(?:@|%40)((?:[\w-]+\.)+[^\W\d_]{2,}|localhost)(?![\w-])"
)
NO_MAIL = re.compile(r"(?i)^\d+\.\d+\.\d+|\.(?:png|jpe?g|gif|webp|svg|avif)$")
CHAT_DOMAINS = ("s.whatsapp.net", "c.us", "g.us")
CHAT_NUMBER = re.compile(r"(?<!\w)(\d{8,15})(?:-\d+)?(?::\d+)?@(?:s\.whatsapp\.net|c\.us|g\.us)")

_GAP = r"[\s().\-\u2010-\u2015]{0,2}"
_END = r"(?![\w-]|\.\d)"
PHONES = (
    re.compile(rf"(?<![\w.+/-])\(?\+(?:\d{_GAP}){{9,14}}\d{_END}"),
    re.compile(rf"(?<![\w.+/-])00[1-9]\d{{0,2}}[ .-]?\d{{2,4}}(?:[ .-]?\d{{2,4}}){{1,3}}{_END}"),
    # Greek numbers without a country code. Landlines need gaps, or every large number would match.
    re.compile(
        r"(?<![\w.+/-])(?:69\d[ -]?\d{3}[ -]?\d{4}|69\d\d[ -]?\d{6}|69\d\d[ -]\d{3}[ -]\d{3}|"
        rf"2[1-8]\d[ -]\d{{3}}[ -]\d{{4}}){_END}"
    ),
)
# Numbers for examples: 555 01xx (reserved for fiction), and numbers that end in seven zeros.
FICTIONAL_PHONE = re.compile(
    r"1?\d{3}55501\d\d|1555\d{7}|0+|\d{1,3}0{7,}|(?:30)?69\d0{7}|(?:30)?2\d\d0{7}"
)


def entropy(value: str) -> float:
    counts = {ch: value.count(ch) for ch in set(value)}
    return -sum(n / len(value) * math.log2(n / len(value)) for n in counts.values())


def looks_random(value: str) -> bool:
    has_mix = bool(re.search(r"[A-Za-z]", value)) and bool(re.search(r"[0-9]", value))
    readable = re.fullmatch(r"[a-z]+(?:[-_.][a-z0-9]+)+", value)
    return has_mix and not readable and entropy(value) >= 3.6


def secrets_in(line: str) -> Iterator[str]:
    """Names of the rules that this line breaks."""
    for rule, pattern in SECRET_RULES.items():
        if pattern.search(line):
            yield rule
    for match in QUOTED_SECRET.finditer(line):
        if looks_random(match["value"]) and not DIGEST_NAME.search(match["tail"]):
            yield "assigned-secret"
    plain = PLAIN_SECRET.search(line)
    if plain and looks_random(plain["value"]) and not DIGEST_NAME.search(plain["tail"]):
        # One digit is common in the name of a function; a random value has more.
        if len(re.findall(r"\d", plain["value"])) >= 2:
            yield "assigned-secret"
    if any(looks_random(match["value"]) for match in BEARER_SECRET.finditer(line)):
        yield "bearer-token"


def home_folders_in(line: str) -> Iterator[str]:
    """User names in home-folder paths, lower case."""
    for pattern in (HOME_PATH, DASHED_HOME_PATH):
        for match in pattern.finditer(line):
            name = match.group(1).lower().rstrip(".")
            if name:
                yield name


def mail_domains_in(line: str) -> Iterator[str]:
    for match in EMAIL.finditer(line):
        name, domain = match.group(1), match.group(2).lower()
        # git@host is an account of a service. Versions and pictures only look like addresses.
        if name != "git" and domain not in CHAT_DOMAINS and not NO_MAIL.search(domain):
            yield domain


def phones_in(line: str) -> Iterator[str]:
    """Digits of numbers that could belong to a real person."""
    found = [match.group(0) for pattern in PHONES for match in pattern.finditer(line)]
    found += [match.group(1) for match in CHAT_NUMBER.finditer(line)]
    for text in found:
        digits = re.sub(r"\D", "", text).removeprefix("00")
        if len(digits) >= 10 and not FICTIONAL_PHONE.fullmatch(digits):
            yield digits
