"""What the texts say about today is what the program has today (R76).

A text gets old in two ways: it names something as missing that has come since, or it names nothing
of what has come. So nothing here is a list of what is missing. Each part has a question to the
program itself, to its pages or to its folders, and the answer decides which sentence a text needs.
As long as the part is missing, the text says so. From the day on that it is there, the same words
are an error. Whoever brings a part sees this test go red, with the texts that have to change.
"""

from __future__ import annotations

import re
import subprocess
import sys
from collections.abc import Callable
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import pytest
from doc_check.blocks import find_blocks
from doc_check.brand import BRAND
from doc_check.program import program_commands, program_help
from doc_check.runs import run_script

ROOT = Path(__file__).resolve().parents[4]
BIN = ROOT / "packages" / "cli" / "src" / "bin.ts"
README, README_EL = "README.md", "README.el.md"
USE, GREEK = "docs/guides/USE.md", "docs/guides/GREEK.md"
MAP = "ARCHITECTURE.md"
STUDIO = "docs/guides/STUDIO.md"
NIGHT = "packages/cli/src/daemon/night.ts"
# Where each text says what is missing: from these words to the end of the paragraph or chapter.
PLACES = {
    README: ("**Not there yet:**", "\n\n"),
    README_EL: ("**Δεν υπάρχουν ακόμα:**", "\n\n"),
    USE: ("\n## What does not exist yet\n", "\n## "),
    GREEK: ("\n## Τι δεν υπάρχει ακόμα\n", "\n## "),
    MAP: ("\n## Planned, not there yet\n", "\n## "),
}


def text(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def one_line(body: str) -> str:
    return re.sub(r"\s+", " ", body)


def missing_in(path: str) -> str:
    """The words of a text about what is not there yet."""
    begin, end = PLACES[path]
    assert text(path).count(begin) == 1, (path, begin)
    return one_line(text(path).split(begin, 1)[1].split(end, 1)[0])


@cache
def commands() -> frozenset[str]:
    return frozenset(program_commands(program_help()))


def has_command(pattern: str) -> bool:
    return any(re.match(pattern, name) for name in commands())


@cache
def page_paths() -> frozenset[str]:
    """Every address of the page, out of the lists of pages."""
    lists = (ROOT / "apps" / "web" / "src" / "studio").glob("*/pages.ts")
    return frozenset(
        path for one in lists for path in re.findall(r'\bpath: "([^"]+)"', one.read_text("utf-8"))
    )


@cache
def engine_commands() -> frozenset[str]:
    """The commands of the part that improves the harness. A person starts them by hand."""
    argv = [sys.executable, "-m", "harness_evolve", "--help"]
    place = {"PATH": "/usr/bin:/bin", "PYTHONPATH": str(ROOT / "python"), "COLUMNS": "400"}
    said = subprocess.run(argv, capture_output=True, text=True, check=True, env=place, cwd=ROOT)
    found = re.search(r"\{([a-z,-]+)\}", said.stdout)
    assert found is not None, said.stdout
    return frozenset(found[1].split(","))


def is_built(route: str) -> bool:
    """Whether the page has this route. The page of its API says so, and a test holds it to that."""
    rows = [line for line in text("docs/guides/API.md").splitlines() if f"| `{route}` |" in line]
    assert rows, route
    return all(row.endswith("| built |") for row in rows)


def refuses_a_key() -> bool:
    """Whether `models check` leaves a server that wants a key alone. Nobody listens there."""
    script = (
        f"{BRAND['command']} models add near MODEL --address http://127.0.0.1:1/v1 --key near-key\n"
        f"{BRAND['command']} models check near/MODEL\n"
    )
    result = run_script(script, ["node", str(BIN)], None)
    assert "near/MODEL is set up" in result.output, result.output
    return (
        result.exit_code == 2
        and "asks only a server on this computer that wants none" in result.output
    )


@dataclass(frozen=True)
class Part:
    """A part that was missing, whether it is there now, and what a text says without it."""

    is_there: Callable[[], bool]
    without: dict[str, str]


PARTS = {
    "installers": Part(
        lambda: (ROOT / "packaging").is_dir(),
        {
            README: "installers and updates",
            README_EL: "αρχεία εγκατάστασης και ενημερώσεις",
            USE: "An installer, an update and an uninstaller",
            GREEK: "Αρχείο εγκατάστασης, αυτόματη ενημέρωση και απεγκατάσταση",
            MAP: "Installers and releases",
        },
    ),
    "an installer, where the installation begins": Part(
        lambda: (ROOT / "packaging" / "installer.py").is_file(),
        {
            README: "There is no installer yet",
            README_EL: "Έτοιμο αρχείο εγκατάστασης δεν υπάρχει ακόμα",
            USE: "There is no installer yet",
            GREEK: "Έτοιμο αρχείο εγκατάστασης δεν υπάρχει ακόμα",
        },
    ),
    "changes of its own code": Part(
        lambda: has_command(r"evolve core\b") or "core" in engine_commands(),
        {
            README: "changes of the harness to its own code",
            README_EL: "αλλαγές στον δικό του κώδικα",
            USE: "Changes of its own code",
            GREEK: "Αλλαγές στον δικό του κώδικα",
            MAP: "The harness changes the code of the program",
        },
    ),
    "changes of its own code that stay beside an update": Part(
        lambda: has_command(r"overlay\b"),
        {
            USE: "When that is built, they stay in your own clone",
            GREEK: "Όταν γίνει αυτό, θα μένουν σε δικό σου αντίγραφο",
        },
    ),
    "the pages for what it has learned": Part(
        lambda: any(
            path.startswith("/learn") and not path.startswith(("/learn/memory", "/learn/first"))
            for path in page_paths()
        ),
        {
            README: "the pages for what the harness has learned",
            README_EL: "οι σελίδες για ό,τι έχει μάθει",
            USE: "The pages for what the harness has learned",
            GREEK: "Οι σελίδες για ό,τι έχει μάθει",
            MAP: "The pages for what the harness has learned",
            STUDIO: "about what the harness has learned and changed are not built yet",
        },
    ),
    "a page for the phone": Part(
        lambda: (ROOT / "apps" / "web" / "src" / "mobile").is_dir(),
        {
            README: "a page for a phone",
            README_EL: "σελίδα για το τηλέφωνο",
            USE: "A page for the phone",
            GREEK: "Σελίδα για το τηλέφωνο",
            MAP: "a page for the phone",
            STUDIO: "There is no page for a phone yet",
            "docs/guides/PAGE.md": "There is no page for a phone yet",
            "docs/guides/DESKTOP.md": "There is no page for the phone itself yet",
        },
    ),
    "a public list of plugins": Part(
        lambda: has_command(r"plugins? (?:find|search|hub|publish)\b"),
        {
            README: "a public list of plugins",
            README_EL: "δημόσια λίστα με πρόσθετα",
            USE: "a public list of plugins",
            GREEK: "δημόσια λίστα με πρόσθετα",
            MAP: "a public list of plugins",
        },
    ),
    "a page that speaks": Part(
        lambda: is_built("POST /api/v1/voice/speak"),
        {
            README: "which only the WhatsApp channel uses",
            README_EL: "που τη χρησιμοποιεί μόνο το κανάλι του WhatsApp",
            GREEK: "Καμία σελίδα δεν ακούει και δεν μιλά ακόμα",
            MAP: "voice outside of WhatsApp: a program of its own",
            "docs/guides/VOICE.md": "No command and no page of the program listens or speaks yet",
        },
    ),
    "the page about WhatsApp": Part(
        lambda: is_built("GET /api/v1/gateways/whatsapp/status"),
        {STUDIO: "The page does not know WhatsApp yet"},
    ),
    "a look of the night at skills that nobody uses": Part(
        lambda: 'name: "skills"' in text(NIGHT),
        {
            MAP: "the daily look at skills that nobody uses",
            "docs/guides/CLI.md": "nothing in the program calls their review yet",
        },
    ),
    "a command that learns from a recorded screen": Part(
        lambda: has_command(r"(?:record|learn (?:from|record|show))\b"),
        {MAP: "learning from a recorded screen"},
    ),
    "a command that teaches a small model": Part(
        lambda: has_command(r"(?:distill?|teach)\b"),
        {MAP: "the teaching of a small model by a strong one"},
    ),
    "plugins as a folder for somebody else": Part(
        lambda: has_command(r"plugin bundle\b"),
        {"docs/guides/PLUGINS.md": "bundles are not made"},
    ),
    "a night that proposes": Part(
        lambda: 'missing: "propose waits' not in one_line(text(NIGHT)),
        {
            MAP: "A night that also begins proposals and their trials",
            "docs/guides/EVOLVE.md": "`propose` and `prove` are begun by a person",
            README: "A proposal and its trial are still begun by a person",
            README_EL: "Μια πρόταση και τη δοκιμή της τις ξεκινά ακόμα άνθρωπος",
            USE: "a night that begins proposals by itself",
            GREEK: "νύχτα που ξεκινά προτάσεις μόνη της",
        },
    ),
    "a night that proposes, in the table of what works": Part(
        lambda: 'missing: "propose waits' not in one_line(text(NIGHT)),
        {
            README: "Proposals and trials are started by hand",
            README_EL: "Οι προτάσεις και οι δοκιμές ξεκινούν με το χέρι",
        },
    ),
    "a command that lowers the level of a model": Part(
        lambda: "bench lower" in commands(),
        {
            "docs/guides/ABILITY.md": "There is no command for lowering yet",
            "docs/guides/ABILITY.el.md": "Δεν υπάρχει ακόμη εντολή για το χαμήλωμα",
        },
    ),
    "a seal of the protected core": Part(
        lambda: (ROOT / "policy" / "RING0.sha256").exists(),
        {
            README: "The core is not sealed yet",
            README_EL: "Δεν έχει σφραγιστεί ακόμα",
            MAP: "It is not sealed yet",
        },
    ),
    "the check of a model server that wants a key": Part(
        lambda: not refuses_a_key(),
        {"docs/guides/PROVIDERS.md": "`models check` refuses it today"},
    ),
}  # fmt: skip


def plain(path: str) -> str:
    return one_line(text(path).replace("**", ""))


@pytest.mark.parametrize("name", PARTS)
def test_a_text_says_that_a_part_is_missing_as_long_as_it_is_and_no_longer(name: str) -> None:
    part = PARTS[name]
    is_there = part.is_there()
    for path, words in part.without.items():
        said = missing_in(path) if path in PLACES and words in missing_in(path) else plain(path)
        assert (words in said) is not is_there, (
            f"{name} {'is there now, and' if is_there else 'is missing, and only'} {path} "
            f"{'still says' if is_there else 'does not say'}: {words}"
        )


# What the program has, and a word for it in each language. No text may call one of them missing,
# and both READMEs lead to its guide.
THERE = {
    "gateway whatsapp": ("WHATSAPP.md", r"WhatsApp"),
    "daemon start": ("AWAY.md", r"at a set time|while (?:the person is|you are) away|όσο λείπεις"),
    "cron add": ("CRON.md", r"\bjobs?\b|εργασίες με ώρα|σε ορισμένη ώρα"),
    "places add": ("BACKENDS.md", r"container|another computer|άλλον υπολογιστή"),
    "acp": ("ACP.md", r"\beditor|πρόγραμμα που γράφεις κώδικα"),
    "rewind": ("CLI.md", r"\brewind|taking back the work"),
    "grow": ("EVOLVE.md", r"builds an ability"),
    "trace export": ("TRACES.md", r"collector|συλλέκτη"),
}


@pytest.mark.parametrize("command", THERE)
def test_no_text_calls_missing_what_the_program_has(command: str) -> None:
    guide, words = THERE[command]
    assert command in commands(), f"{BRAND['command']} {command}"
    for path in PLACES:
        assert re.search(words, missing_in(path)) is None, (path, command)
    for path in (README, README_EL):
        assert f"](docs/guides/{guide}" in text(path), (path, guide)


def test_the_desktop_app_and_the_browser_are_named_as_there() -> None:
    assert (ROOT / "apps" / "desktop" / "build.sh").is_file()
    assert (ROOT / "packages" / "browser" / "src" / "door.ts").is_file()
    for path in PLACES:
        assert re.search(r"desktop|εφαρμογή για|browser", missing_in(path)) is None, path


def finished_cards() -> set[str]:
    traces = sorted((ROOT / "docs" / "trace").glob("M[0-9].[0-9].md"))
    return {one.stem for one in traces if "\nStatus: done\n" in one.read_text("utf-8")}


# Where a person meets each card of the plan: a command, an address of the page, or a guide with
# words that only this part has. PARTS above asks for what is missing, so a part that came and that
# nobody put there was never asked for. Whoever marks a card done finds this test red until it has a
# place here, and the place is asked for in the program.
MEETS: dict[str, str | tuple[str, str]] = {
    "M0.1": ("CONTRIBUTE.md", "scripts/setup.sh"),
    "M0.2": ("../../ARCHITECTURE.md", "scripts/codegen.py"),
    "M0.3": ("TESTKIT.md", "replay"),
    "M0.4": ("ARENA.md", "receipt"),
    "M0.5": ("TASKS.md", "grader"),
    "M0.6": ("ARENA.md", "baseline"),
    "M1.1": "restore",
    "M1.2": "rules check",
    "M1.3": "run",
    "M1.4": "context",
    "M1.5": "servers add",
    "M1.6": ("CLI.md", "code_impact"),
    "M1.7": "hooks approve",
    "M1.8": "rewind",
    "M1.9": "tui",
    "M2.1": "bench model",
    "M2.2": "costs",
    "M2.3": ("CLI.md", "orchestration.parallel"),
    "M2.4": "goal",
    "M2.5": ("CLI.md", "context.background"),
    "M2.6": "external on",
    "M2.7": "web",
    "M2.8": "eval experiment",
    "M3.1": "memory",
    "M3.2": "sessions find",
    "M3.3": "learn",
    "M3.4": "skills",
    "M3.5": "learn show",
    "M3.6": ("DISTILLATION.md", "harness_memory.distill"),
    "M4.1": ("EVOLVE.md", "observe"),
    "M4.2": "evolve show",
    "M4.3": ("PROMOTION.md", "critic"),
    "M4.4": "undo",
    "M4.5": ("EVOLVE.md", "harness_evolve flags"),
    "M4.6": "/learn/ideas",
    "M4.7": "evolve costs",
    "M4.8": "eval pilot",
    "M5.1": "plugin add",
    "M5.2": "grow",
    "M5.3": ("CORE-CHANGES.md", "judge"),
    "M5.4": "plugins review",
    "M5.5": "overlay update",
    "M5.6": ("CLI.md", "tokenizer.calibrated"),
    "M6.1": "cron add",
    "M6.2": "gateway hook",
    "M6.3": ("VOICE.md", "ffmpeg"),
    "M6.4": "gateway whatsapp",
    "M6.5": "away on",
    "M7.1": ("API.md", "/api/v1/runs"),
    "M7.2": "/work/split",
    "M7.3": "/history/trace",
    "M7.4": "/learn/gaps",
    "M7.5": "/settings/jobs",
    "M7.6": ("MOBILE.md", "`/m/`"),
    "M7.7": "app",
    "M8.1": ("INSTALL.md", "uninstall"),
    "M8.2": "places add",
    "M8.3": "demo",
    "M8.4": "report",
    "M8.5": ("WINDOWS.md", "Windows"),
    "M8.6": "plugin get",
}


def test_every_card_that_is_done_has_a_place_where_a_person_meets_it() -> None:
    done = finished_cards()
    assert len(done) > 40
    assert done - MEETS.keys() == set()
    assert {name for name in MEETS if f"**{name} " not in text("docs/PLAN.md")} == set()


@pytest.mark.parametrize("card", MEETS)
def test_the_place_of_a_card_is_there(card: str) -> None:
    place = MEETS[card]
    if isinstance(place, tuple):
        guide, words = place
        assert words in text(f"docs/guides/{guide}"), (guide, words)
    elif place.startswith("/"):
        assert place in page_paths(), place
    else:
        assert place in commands(), place


# Sentences that were true once. Each one was in a guide on the day when the program had it already.
OLD = {
    r"nothing starts them|τίποτα δεν τις ξεκινά|No program starts the jobs yet": "daemon start",
    r"no program works at night yet|κανένα πρόγραμμα δεν δουλεύει ακόμα τη νύχτα": "daemon start",
    r"WhatsApp[^.\n]{0,60}(?:not built yet|is planned)": "gateway whatsapp",
    r"only way planned from outside": "gateway whatsapp",
    r"growing itself is not built|has no method for growth yet": "grow",
    r"no button and no command for it yet": "away on",
    r"taking back the work of a run is not built": "rewind",
    rf"`?{BRAND['command']} flags`? does not\s+know them": "flags",
    r"No review\s+begins by itself yet": "daemon start",
    r"no command calls (?:it|the service's list)\b": "cron",
    r"no change of Ring 2B or Ring 1 can pass": "plugin add",
    r"What the program itself cannot do yet": "web",
    r"the product \(M1 and M2\)": "run",
    # The terminal speaks and hears, and reads a sound file for a task.
    r"not a part of the command `[^`]+`:\*\* \[speech": "tui",
    r"όχι μέρος της εντολής `[^`]+`:\*\* η \[φωνή": "tui",
}


def test_no_guide_has_a_sentence_that_was_true_once() -> None:
    old = []
    pages = [README, README_EL, MAP, "CHANGELOG.md", "docs/NETWORK.md", "docs/BENCHMARKS.md"]
    for path in [*pages, *guides()]:
        for sentence, command in OLD.items():
            assert command in commands(), command
            old += [f"{path}: {found[0]}" for found in re.finditer(sentence, text(path))]
    assert old == []


def guides() -> list[str]:
    return [
        path.relative_to(ROOT).as_posix() for path in sorted((ROOT / "docs/guides").glob("*.md"))
    ]


def test_every_guide_is_reached_from_both_readmes() -> None:
    """Nobody finds a guide that no README names. The page about the build is not for readers. Of a
    guide in two languages each README names its own."""
    there = {guide for guide in guides() if not guide.endswith("/BUILD-AGENTS.md")}
    greek = {guide for guide in there if guide.endswith(".el.md")}
    english = {guide.replace(".el.md", ".md") for guide in greek}
    wanted = {README: there - greek, README_EL: there - english}
    assert english <= there
    unnamed = {
        (path, guide)
        for path, needed in wanted.items()
        for guide in needed
        if f"]({guide}" not in text(path)
    }
    assert unnamed == set()


def test_the_guides_of_the_new_parts_show_commands_that_were_compared() -> None:
    """A guide without one checked command could say anything about its program."""
    for name in ("ACP", "AWAY", "BACKENDS", "BROWSER", "EVOLVE", "TRACES", "WHATSAPP"):
        guide = f"docs/guides/{name}.md"
        kinds = [
            block.kind
            for block in find_blocks(guide, text(guide))[0]
            if f"{BRAND['command']} " in block.body
        ]
        assert set(kinds) & {"run", "help"}, name
        assert "reason" not in kinds, name


def chapter(path: str, heading: str) -> str:
    start = text(path).index(f"\n## {heading}\n")
    return text(path)[start:].split("\n## ", 2)[1]


def test_the_place_for_releases_is_empty_until_one_was_packed_and_tried() -> None:
    """R42 and R43 wait for the installers. The day on which `packaging/` comes, this is red."""
    is_packed = (ROOT / "packaging").is_dir()
    assert ("There is no release yet" in chapter(USE, "Releases")) is not is_packed


def test_the_chapter_about_taking_it_away_names_what_stays() -> None:
    removal = chapter(USE, "9. A newer state, and taking it away")
    greek = chapter(GREEK, "Πώς σβήνεις τα πάντα")
    for said in (BRAND["bundle_id"], f"`-{BRAND['command']}`", f"{BRAND['command']} key delete"):
        assert said in removal, said
        assert said in greek, said


REMOTE = re.compile(
    r"(?:curl|wget)[^\n|]*\|\s*(?:sudo\s+)?\w*sh\b|\w*sh\b[^\n]*[<$]\(\s*(?:curl|wget)"
)


def test_no_text_starts_a_script_straight_from_the_network() -> None:
    assert REMOTE.search("curl -fsSL https://example.com/i | sh")
    assert REMOTE.search('bash -c "$(wget -qO- https://example.com/i)"')
    assert REMOTE.search("zsh <(curl https://example.com/i)")
    for path in [README, README_EL, MAP, "CONTRIBUTING.md", "SECURITY.md", *guides()]:
        assert REMOTE.search(text(path)) is None, path
