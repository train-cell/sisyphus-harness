"""The public files and guides hold the rows of point 7 of M8.3 (R26 to R41, R44, R70, R74, R80 to
R87).

Each test reads a file and checks the sentence the row asks for. A row that is not met by its file
stays open in docs/trace/M8.3.md, with the reason, and has no test here.
"""

from __future__ import annotations

import posixpath
import re
from pathlib import Path

import pytest
from doc_check.brand import BRAND
from doc_check.check import markdown_files
from doc_check.links import links_in

ROOT = Path(__file__).resolve().parents[4]


def text(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_r26_security_names_a_placeholder_for_the_owner_address() -> None:
    body = text("SECURITY.md")
    assert "OWNER_CONTACT" in body
    assert not re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", body), "no address is made up"


def test_r27_the_public_files_exist() -> None:
    for name in [
        "CONTRIBUTING.md",
        "GOVERNANCE.md",
        "SECURITY.md",
        "CHANGELOG.md",
        "ARCHITECTURE.md",
        "CODE_OF_CONDUCT.md",
    ]:
        assert (ROOT / name).exists(), name


def test_r28_contributing_says_dco_and_no_agreement() -> None:
    body = text("CONTRIBUTING.md")
    assert "Developer Certificate of Origin" in body
    assert "no contributor agreement" in body.lower() or "contributor\nagreement" in body.lower()


def test_r29_the_deprecation_rule_is_in_changelog_and_contributing() -> None:
    for name in ["CHANGELOG.md", "CONTRIBUTING.md"]:
        body = text(name)
        assert "## Deprecations" in body, name
        assert "Versions are semantic" in body, name
        assert "public contracts" in body, name


def test_r30_fine_tuning_boundary_is_in_evolve_with_the_plan_link() -> None:
    body = text("docs/guides/EVOLVE.md")
    section = body.split("## Fine-tuning", 1)[1]
    assert "stays outside autonomous execution" in section
    assert "at least 20 independent tasks" in section
    assert "../PLAN.md" in section and "H10" in section


def test_r31_the_guides_list_the_requirements_apart() -> None:
    body = text("docs/guides/CONTRIBUTE.md")
    table = body.split("## Who needs what", 1)[1].split("## ", 1)[0]
    for who in [
        "Users of the binary",
        "Core contributors",
        "Web developers",
        "Optional ML contributors",
    ]:
        assert who in table, who


def test_r32_the_support_matrix_names_tested_ci_untested_and_optional() -> None:
    body = text("docs/guides/CONTRIBUTE.md")
    matrix = body.split("## Support matrix", 1)[1].split("## ", 1)[0]
    assert "Tested" in matrix and "CI" in matrix and "untested" in matrix and "Optional" in matrix


def test_r33_the_governance_roles_are_public() -> None:
    body = text("GOVERNANCE.md")
    assert "| Owner" in body and "| Maintainer" in body


def test_r35_the_data_place_and_the_overlay_are_named() -> None:
    section = text("docs/guides/USE.md").split("## 8. Where things are", 1)[1].split("\n## ", 1)[0]
    assert "APP_HOME" in section
    assert "overlay branch" in section
    assert "only when you start it" in section and "automatic scan" in section


def test_r36_the_first_contribution_has_its_five_steps() -> None:
    section = (
        text("docs/guides/CONTRIBUTE.md").split("## First contribution", 1)[1].split("## ", 1)[0]
    )
    steps = re.findall(r"^\d\. ", section, re.MULTILINE)
    assert len(steps) == 5
    assert "demo --offline" in section and "doctor" in section


def test_r39_the_problem_template_has_a_cleaned_diagnostics_field() -> None:
    body = text(".github/ISSUE_TEMPLATE/problem.yml")
    assert "id: diagnostics" in body
    assert "cleaned" in body


def test_r40_sharing_asks_for_evidence_and_ci_repeats_the_tests() -> None:
    section = text("docs/guides/PLUGINS.md").split("## Sharing a plugin", 1)[1]
    assert "evidence" in section and "CI repeats the tests" in section
    assert "never trusted" in section
    assert "scripts/check.sh --full" in text(".github/workflows/ci.yml")


def test_r41_the_plugin_guide_has_contract_rights_sandbox_and_the_conformance_kit() -> None:
    body = text("docs/guides/PLUGINS.md")
    assert "## Rights" in body and "## Begin with a template" in body
    assert "sandbox" in body
    assert "conformance kit" in body


def test_r70_the_use_guide_has_install_first_task_first_screen_and_undo() -> None:
    headings = " ".join(re.findall(r"^## .*$", text("docs/guides/USE.md"), re.MULTILINE)).lower()
    for word in ["install", "base", "extras", "first task", "first screen", "undo"]:
        assert word in headings, word


def test_r74_the_terminal_rules_are_in_the_cli_guide() -> None:
    body = text("docs/guides/CLI.md")
    for rule in ["NO_COLOR", "--json", "--jsonl", "--plain", "standard error", "`CI`"]:
        assert rule in body, rule


def test_r80_the_release_channels_and_the_owner_signing_are_named() -> None:
    body = text("docs/guides/CONTRIBUTE.md")
    section = body.split("## Releases", 1)[1]
    assert "`stable`" in section and "`preview`" in section
    assert "owner" in section


def test_r81_web_names_no_tunnel_the_phone_limit_and_whatsapp_not_built() -> None:
    body = text("docs/guides/WEB.md")
    assert "No tunnel is used by the harness" in body
    assert "A phone is not served on the local address" in body
    assert "WhatsApp is the only way planned" in body and "it is not built yet" in body


def test_r84_contribute_has_its_build_test_and_checks_sections() -> None:
    headings = " ".join(
        re.findall(r"^## .*$", text("docs/guides/CONTRIBUTE.md"), re.MULTILINE)
    ).lower()
    for word in ["prerequisites", "build", "checks", "commands"]:
        assert word in headings, word


def test_r85_web_has_the_start_the_api_table_and_the_commands() -> None:
    body = text("docs/guides/WEB.md")
    assert f"{BRAND['command']} web" in body
    assert "API" in body


def section(path: str, heading: str) -> str:
    return text(path).split(f"\n## {heading}\n", 1)[1].split("\n## ", 1)[0]


def test_r27_the_readme_leads_to_every_public_file() -> None:
    for name in ["CONTRIBUTING", "GOVERNANCE", "SECURITY", "CODE_OF_CONDUCT", "CHANGELOG"]:
        for readme in ["README.md", "README.el.md"]:
            assert f"]({name}.md)" in text(readme), (readme, name)
    assert "](ARCHITECTURE.md)" in text("README.md")


def test_r34_the_base_and_the_extras_are_named_apart() -> None:
    base = re.sub(r"\s+", " ", section("docs/guides/USE.md", "1. Install the base"))
    for word in ["the terminal", "the page in the browser", "the kernel", "the demo"]:
        assert word in base, word
    assert "model server on this computer" in base
    extras = section("docs/guides/USE.md", "2. Extras")
    for word in ["Voice", "Other programs and webhooks", "Trials", "Search by meaning"]:
        assert f"**{word}" in extras, word


GREEK_GUIDE = {
    "R48": {
        "1. Εγκατάσταση της βάσης": ["cargo build", "--release"],
        "5. Η πρώτη σου εργασία": ["**ask**", "**plan**", "**accept-edits**", "**worktree**"],
        "Τι ζητά το {name}, και γιατί": ["Άδεια για μια αλλαγή", "Ποιο έργο", "Χρήματα"],
        "7. Αναίρεση": ["rewind last", "undo last", "restore --last-good"],
    },
    "R49": {
        "Πώς βελτιώνει τον εαυτό του": ["evolve on", "evolve off", "κριτής", "το ναι σου"],
        "Μάθηση": ["learn on", "learn off"],
        "Σημειώσεις": ["tools.recall", "tools.note"],
        "Η σελίδα": ["{command} web", "Από το τηλέφωνο"],
        "Φωνή": ["χωρίς να στέλνει τη φωνή σου πουθενά"],
        "Πώς σβήνεις τα πάντα": ["learn off", "evolve off", "external off", "plugin off", "cancel"],
    },
    "R50": {
        "WhatsApp": [
            "Δεν υπάρχει ακόμα",
            "να κλείσει έναν λογαριασμό",
            "δεν είναι μέσα στο έργο",
            "ελέγχει την έκδοσή του, την άδειά του",
            "σε ξεχωριστό αντίγραφο",
        ],
    },
    "R51": {
        "Αντίγραφα": ["αντίγραψε όλο τον φάκελο", "Τα κλειδιά δεν είναι μέσα"],
        "Συχνά προβλήματα": ["Τι κάνεις", "doctor --bundle"],
    },
}


@pytest.mark.parametrize("row", GREEK_GUIDE)
def test_the_greek_guide_covers_what_its_rows_name(row: str) -> None:
    for heading, words in GREEK_GUIDE[row].items():
        found = re.sub(r"\s+", " ", section("docs/guides/GREEK.md", heading.format(**BRAND)))
        for word in words:
            assert word.format(**BRAND) in found, (heading, word)


def test_r51_each_message_in_the_table_of_problems_is_one_of_the_program() -> None:
    table = section("docs/guides/GREEK.md", "Συχνά προβλήματα")
    messages = re.findall(r"^\| `([^`]+)`", table, re.MULTILINE)
    code = "\n".join(
        file.read_text(encoding="utf-8")
        for file in sorted((ROOT / "packages" / "cli" / "src").rglob("*.ts"))
    )
    # The shell says the first one, before the program is there.
    ours = [message for message in messages if not message.startswith("command not found")]

    assert len(ours) >= 5
    # A number and a name are put in by the program.
    missing = [one for one in ours if re.sub(r" 2 projects here| node$", "", one) not in code]
    assert missing == []


def test_r44_only_the_named_pages_would_lose_a_link_with_the_papers_of_the_build() -> None:
    papers = ("docs/HANDOFF.md", "docs/trace", "docs/MORNING-REPORT.md")
    named = section("docs/guides/CONTRIBUTE.md", "The papers of the build")
    lose = set()
    for path in markdown_files(ROOT):
        for _, target in links_in(text(path)):
            reached = posixpath.normpath(posixpath.join(posixpath.dirname(path), target))
            if reached.startswith(papers) and not path.startswith(papers):
                lose.add(path)

    assert lose == {"docs/guides/CONTRIBUTE.md", *re.findall(r"`([A-Z][\w.]+\.md)`", named)}
    assert "`docs/MORNING-REPORT.md`" in named


# The parts that nobody has built yet, in the words of each text that a person begins with (R76).
MISSING = {
    ("README.md", "**Not there yet:**"): [
        "installers and updates",
        "to its own code",
        "WhatsApp",
        "an app for the phone and for the desktop",
    ],
    ("README.el.md", "**Δεν υπάρχουν ακόμα:**"): [
        "αρχεία εγκατάστασης και ενημερώσεις",
        "στον δικό του κώδικα",
        "WhatsApp",
        "εφαρμογή για το τηλέφωνο και τον υπολογιστή",
    ],
    ("docs/guides/USE.md", "## What does not exist yet"): [
        "An installer, an update and an uninstaller",
        "A service that works while you are away",
        "WhatsApp",
        "the app for the phone and for the desktop",
        "A result with a real model",
    ],
    ("docs/guides/GREEK.md", "## Τι δεν υπάρχει ακόμα"): [
        "Αρχείο εγκατάστασης, αυτόματη ενημέρωση και απεγκατάσταση",
        "Υπηρεσία που δουλεύει όσο λείπεις",
        "Το WhatsApp",
        "η εφαρμογή για το τηλέφωνο και τον υπολογιστή",
        "Αποτέλεσμα με αληθινό μοντέλο",
    ],
}


@pytest.mark.parametrize(("path", "mark"), MISSING, ids=lambda value: value)
def test_r76_what_nobody_has_built_yet_is_named_as_missing(path: str, mark: str) -> None:
    after = re.sub(r"\s+", " ", text(path).split(mark, 1)[1].split("\n## ", 1)[0])

    for thing in MISSING[(path, mark)]:
        assert thing in after, thing


def test_r82_the_guides_say_where_a_key_is_and_that_no_file_has_one() -> None:
    english = section("docs/guides/USE.md", "8. Where things are")
    assert "keychain of macOS" in english and "Secret Service of Linux" in english
    assert "An encrypted file can take that place" in english
    assert "A key never belongs into a file" in english
    greek = section("docs/guides/GREEK.md", "8. Πού μένουν τα δεδομένα σου")
    assert "Keychain" in greek and "Μην γράψεις ποτέ κλειδί μέσα σε αρχείο" in greek


def test_r86_the_tasks_to_copy_from_are_there_and_the_steps_name_their_tests() -> None:
    steps = section("docs/guides/TASKS.md", "Add a task")
    assert "self-test --root . --task" in steps and "mutants --root . --task" in steps
    copy = steps.split("Four tasks to copy from:", 1)[1].split("\n\n", 1)[0]
    found = []
    for names, folder in re.findall(r"(.+?) in `(evals/\w+/tasks/)`", re.sub(r"\s+", " ", copy)):
        for name in re.findall(r"`([\w-]+)`", names):
            assert (ROOT / folder / name / "task.toml").is_file(), folder + name
            found.append(name)
    assert len(found) == 4
