"""The public files and guides hold the rows of point 7 of M8.3 (R26 to R41, R44, R70, R74, R80 to
R87).

Each test reads a file and checks the sentence the row asks for. A row that is not met by its file
stays open in docs/trace/M8.3.md, with the reason, and has no test here.
"""

from __future__ import annotations

import re
from pathlib import Path

from doc_check.brand import BRAND

ROOT = Path(__file__).resolve().parents[4]


def text(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_r26_security_names_a_placeholder_for_the_owner_address():
    body = text("SECURITY.md")
    assert "OWNER_CONTACT" in body
    assert not re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", body), "no address is made up"


def test_r27_the_public_files_exist():
    for name in [
        "CONTRIBUTING.md",
        "GOVERNANCE.md",
        "SECURITY.md",
        "CHANGELOG.md",
        "ARCHITECTURE.md",
        "CODE_OF_CONDUCT.md",
    ]:
        assert (ROOT / name).exists(), name


def test_r28_contributing_says_dco_and_no_agreement():
    body = text("CONTRIBUTING.md")
    assert "Developer Certificate of Origin" in body
    assert "no contributor agreement" in body.lower() or "contributor\nagreement" in body.lower()


def test_r29_the_deprecation_rule_is_in_changelog_and_contributing():
    for name in ["CHANGELOG.md", "CONTRIBUTING.md"]:
        body = text(name)
        assert "## Deprecations" in body, name
        assert "Versions are semantic" in body, name
        assert "public contracts" in body, name


def test_r30_fine_tuning_boundary_is_in_evolve_with_the_plan_link():
    body = text("docs/guides/EVOLVE.md")
    section = body.split("## Fine-tuning", 1)[1]
    assert "stays outside autonomous execution" in section
    assert "at least 20 independent tasks" in section
    assert "../PLAN.md" in section and "H10" in section


def test_r31_the_guides_list_the_requirements_apart():
    body = text("docs/guides/CONTRIBUTE.md")
    table = body.split("## Who needs what", 1)[1].split("## ", 1)[0]
    for who in [
        "Users of the binary",
        "Core contributors",
        "Web developers",
        "Optional ML contributors",
    ]:
        assert who in table, who


def test_r32_the_support_matrix_names_tested_ci_untested_and_optional():
    body = text("docs/guides/CONTRIBUTE.md")
    matrix = body.split("## Support matrix", 1)[1].split("## ", 1)[0]
    assert "Tested" in matrix and "CI" in matrix and "untested" in matrix and "Optional" in matrix


def test_r33_the_governance_roles_are_public():
    body = text("GOVERNANCE.md")
    assert "| Owner" in body and "| Maintainer" in body


def test_r35_the_data_place_and_the_overlay_are_named():
    section = text("docs/guides/USE.md").split("## 8. Where things are", 1)[1].split("\n## ", 1)[0]
    assert "APP_HOME" in section
    assert "overlay branch" in section
    assert "only when you start it" in section and "automatic scan" in section


def test_r36_the_first_contribution_has_its_five_steps():
    section = (
        text("docs/guides/CONTRIBUTE.md").split("## First contribution", 1)[1].split("## ", 1)[0]
    )
    steps = re.findall(r"^\d\. ", section, re.MULTILINE)
    assert len(steps) == 5
    assert "demo --offline" in section and "doctor" in section


def test_r39_the_problem_template_has_a_cleaned_diagnostics_field():
    body = text(".github/ISSUE_TEMPLATE/problem.yml")
    assert "id: diagnostics" in body
    assert "cleaned" in body


def test_r40_sharing_asks_for_evidence_and_ci_repeats_the_tests():
    section = text("docs/guides/PLUGINS.md").split("## Sharing a plugin", 1)[1]
    assert "evidence" in section and "CI repeats the tests" in section
    assert "never trusted" in section
    assert "scripts/check.sh --full" in text(".github/workflows/ci.yml")


def test_r41_the_plugin_guide_has_contract_rights_sandbox_and_the_conformance_kit():
    body = text("docs/guides/PLUGINS.md")
    assert "## Rights" in body and "## Begin with a template" in body
    assert "sandbox" in body
    assert "conformance kit" in body


def test_r70_the_use_guide_has_install_first_task_first_screen_and_undo():
    headings = " ".join(re.findall(r"^## .*$", text("docs/guides/USE.md"), re.MULTILINE)).lower()
    for word in ["install", "base", "extras", "first task", "first screen", "undo"]:
        assert word in headings, word


def test_r74_the_terminal_rules_are_in_the_cli_guide():
    body = text("docs/guides/CLI.md")
    for rule in ["NO_COLOR", "--json", "--jsonl", "--plain", "standard error", "`CI`"]:
        assert rule in body, rule


def test_r80_the_release_channels_and_the_owner_signing_are_named():
    body = text("docs/guides/CONTRIBUTE.md")
    section = body.split("## Releases", 1)[1]
    assert "`stable`" in section and "`preview`" in section
    assert "owner" in section


def test_r81_web_names_no_tunnel_the_phone_limit_and_whatsapp_not_built():
    body = text("docs/guides/WEB.md")
    assert "No tunnel is used by the harness" in body
    assert "A phone is not served on the local address" in body
    assert "WhatsApp is the only way planned" in body and "it is not built yet" in body


def test_r84_contribute_has_its_build_test_and_checks_sections():
    headings = " ".join(
        re.findall(r"^## .*$", text("docs/guides/CONTRIBUTE.md"), re.MULTILINE)
    ).lower()
    for word in ["prerequisites", "build", "checks", "commands"]:
        assert word in headings, word


def test_r85_web_has_the_start_the_api_table_and_the_commands():
    body = text("docs/guides/WEB.md")
    assert f"{BRAND['command']} web" in body
    assert "API" in body
