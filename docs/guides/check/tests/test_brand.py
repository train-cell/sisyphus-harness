"""Where the name of the product comes from (R77, plan §2.2 O1 and §17).

A rename touches one file: brand.toml. From there come the constants of the three languages, and all
that the program prints and reads, because no code has the name by hand. The commands of the guides
are checked with that name too. The guides and the README are written by hand, so a rename does not
change them. The last test here names each text that is left behind.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

from doc_check.blocks import find_blocks
from doc_check.brand import BRAND, REPO, brand_of
from doc_check.model import SHELL

sys.path.insert(0, str(REPO / "scripts"))
import codegen

RENAMED = {
    "name": "Quartz",
    "command": "quartz",
    "home_dir": ".quartz",
    "bundle_id": "dev.localhost.quartz",
    "reference_prefix": "QTZ",
    "tagline": "A small test harness that measures and undoes its own work.",
}
CODE = (
    ".ts",
    ".tsx",
    ".mjs",
    ".js",
    ".rs",
    ".py",
    ".sh",
    ".css",
    ".html",
    ".json",
    ".toml",
    ".yml",
)
# Files that have the name and are no code that somebody would have to change by hand.
KNOWN = {
    "brand.toml": "the source of the name",
    "crates/harness-protocol/src/brand_generated.rs": "made from brand.toml",
    "packages/protocol/src/brand.generated.ts": "made from brand.toml",
    "python/harness_protocol/brand_generated.py": "made from brand.toml",
    "schemas/ability.schema.json": "a sentence for the reader of the schema names a command",
    "crates/harness-protocol/src/contracts_generated/ability_generated.rs": "made from that schema",
    "packages/protocol/src/ability.generated.ts": "made from that schema",
    "python/harness_protocol/ability_generated.py": "made from that schema",
    "python/tests/harness_memory/questions.toml": "a question of a person in a collection of texts",
    ".github/ISSUE_TEMPLATE/problem.yml": "a form for people, and GitHub fills in no name",
    "apps/desktop/src-tauri/tauri.conf.json": "written by hand, and compared with brand.toml below",
}
TITLES = {
    "README.md": "# {name}\n",
    "README.el.md": "# {name}\n",
    "docs/guides/USE.md": "{name}",
    "docs/guides/GREEK.md": "{name}",
}


def renamed_root(folder: Path) -> Path:
    lines = []
    for line in (REPO / "brand.toml").read_text(encoding="utf-8").splitlines():
        key = line.split("=")[0].strip()
        if "=" in line and not line.lstrip().startswith("#") and key in RENAMED:
            line = f'{key} = "{RENAMED[key]}"'
        lines.append(line)
    (folder / "brand.toml").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return folder


def old_names() -> re.Pattern[str]:
    prefix = re.escape(BRAND["reference_prefix"])
    return re.compile(rf"(?i:{re.escape(BRAND['name'])})|\b{prefix}-|\b{prefix}\b")


def test_the_settings_of_the_desktop_app_have_the_name_of_the_brand() -> None:
    settings = json.loads((REPO / "apps/desktop/src-tauri/tauri.conf.json").read_text("utf-8"))

    assert settings["productName"] == BRAND["name"]
    assert settings["identifier"] == BRAND["bundle_id"]


def texts_left_behind(brand: dict[str, str]) -> list[str]:
    """The texts for people that do not have this name, and the blocks without its command."""
    found = [
        path
        for path, title in TITLES.items()
        if title.format(**brand) not in (REPO / path).read_text(encoding="utf-8")
    ]
    for path in TITLES:
        text = (REPO / path).read_text(encoding="utf-8")
        blocks = [block for block in find_blocks(path, text)[0] if block.language in SHELL]
        found += [
            f"{path}:{block.line}"
            for block in blocks
            if block.kind == "help" and brand["command"] not in block.body
        ]
    return found


def test_the_renamed_brand_is_in_all_three_constants(tmp_path: Path) -> None:
    outputs = codegen.brand_outputs(renamed_root(tmp_path))

    assert set(outputs) == {path for path, why in KNOWN.items() if why == "made from brand.toml"}
    for path, text in outputs.items():
        for key in ("name", "command", "home_dir", "bundle_id", "reference_prefix"):
            assert f'"{RENAMED[key]}"' in text, (path, key)
        assert old_names().findall(text) == [], path


def test_the_check_of_the_guides_reads_the_renamed_command(tmp_path: Path) -> None:
    assert brand_of(renamed_root(tmp_path)) == RENAMED


def test_no_code_has_the_name_by_hand() -> None:
    files = subprocess.run(
        ["git", "-C", str(REPO), "ls-files", "--cached", "--others", "--exclude-standard"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.splitlines()
    name = re.compile(re.escape(BRAND["name"]), re.IGNORECASE)
    named = {
        file
        for file in files
        if file.endswith(CODE)
        and (REPO / file).is_file()
        and name.search((REPO / file).read_text(encoding="utf-8", errors="replace"))
    }

    assert len(files) > 1000
    assert named == set(KNOWN)


def test_the_texts_have_the_name_of_today_and_a_rename_that_forgets_them_is_seen() -> None:
    assert texts_left_behind(BRAND) == []
    assert {path.split(":")[0] for path in texts_left_behind(RENAMED)} == set(TITLES)
