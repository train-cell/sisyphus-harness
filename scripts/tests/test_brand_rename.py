"""A renamed brand reaches every constant that makes the name, and the old name stays in none of them (R77).

The test renames the brand in a temporary copy of brand.toml and runs the generator on that copy. The
three outputs are the constants of Rust, TypeScript and Python that the program and the page read. The
guides are written by hand and name the product as text, so no generator writes them and this test does
not read them: a rename does not reach the guides, and that is said in the trace.
"""

from __future__ import annotations

import re
from pathlib import Path

import codegen

REPO = Path(__file__).resolve().parents[2]
RENAMED = {
    "name": "Quartz",
    "command": "quartz",
    "home_dir": ".quartz",
    "bundle_id": "dev.localhost.quartz",
    "reference_prefix": "QTZ",
    "tagline": "A small test harness that measures and undoes its own work.",
}
OLD_NAME = re.compile(r"sisyphus|SISYPHUS|Sisyphus|\bSIS-|\bSIS\b")


def renamed_root(folder: Path) -> Path:
    lines = []
    for line in (REPO / "brand.toml").read_text(encoding="utf-8").splitlines():
        key = line.split("=")[0].strip()
        if "=" in line and not line.lstrip().startswith("#") and key in RENAMED:
            line = f'{key} = "{RENAMED[key]}"'
        lines.append(line)
    (folder / "brand.toml").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return folder


def test_the_renamed_brand_is_in_all_three_constants(tmp_path):
    outputs = codegen.brand_outputs(renamed_root(tmp_path))

    assert set(outputs) == {
        "crates/harness-protocol/src/brand_generated.rs",
        "packages/protocol/src/brand.generated.ts",
        "python/harness_protocol/brand_generated.py",
    }
    rust = outputs["crates/harness-protocol/src/brand_generated.rs"]
    assert f'NAME: &str = "{RENAMED["name"]}";' in rust
    assert f'COMMAND: &str = "{RENAMED["command"]}";' in rust
    script = outputs["packages/protocol/src/brand.generated.ts"]
    assert f'name: "{RENAMED["name"]}",' in script
    assert f'homeDir: "{RENAMED["home_dir"]}",' in script
    python = outputs["python/harness_protocol/brand_generated.py"]
    assert f'NAME: Final = "{RENAMED["name"]}"' in python


def test_the_old_name_stays_in_none_of_the_constants(tmp_path):
    outputs = codegen.brand_outputs(renamed_root(tmp_path))

    for path, text in outputs.items():
        found = OLD_NAME.findall(text)
        assert found == [], (path, found)


def test_the_real_brand_still_gives_the_real_name():
    outputs = codegen.brand_outputs(REPO)

    assert 'NAME: &str = "Sisyphus";' in outputs["crates/harness-protocol/src/brand_generated.rs"]
