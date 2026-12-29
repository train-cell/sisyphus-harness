"""Generated files follow their sources, and the public plan holds nothing private."""

import json
import re
import unicodedata
from pathlib import Path

import codegen
import public_plan
import pytest

REPO = Path(__file__).resolve().parents[2]


def copy_brand(tmp_path: Path) -> Path:
    (tmp_path / "brand.toml").write_text(
        (REPO / "brand.toml").read_text(encoding="utf-8"), encoding="utf-8"
    )
    return tmp_path


def test_repository_has_no_drift() -> None:
    assert codegen.main(["--check"]) == 0


def test_generated_files_hold_no_character_that_a_reader_cannot_see() -> None:
    """A schema pattern can name control characters. Raw in a source file, no review shows them."""
    folders = ("crates/harness-protocol/src", "packages/protocol/src", "python/harness_protocol")
    files = [
        path
        for folder in folders
        for path in (REPO / folder).rglob("*")
        if path.is_file() and "generated" in path.relative_to(REPO).as_posix()
        if "__pycache__" not in path.parts
    ]
    assert len(files) >= 48
    hidden = [
        f"{path.relative_to(REPO).as_posix()}: U+{ord(char):04X}"
        for path in files
        for char in sorted(set(path.read_text(encoding="utf-8")) - {"\n"})
        if unicodedata.category(char) in {"Cc", "Cf", "Zl", "Zp"}
    ]
    assert not hidden, "\n".join(hidden)


def test_planted_drift_in_brand_is_found(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = ["--root", str(copy_brand(tmp_path))]
    assert codegen.main([*root, "--check"]) == 1, "nothing is generated yet"
    assert codegen.main(root) == 0
    assert codegen.main([*root, "--check"]) == 0
    capsys.readouterr()
    changed = tmp_path / "packages/protocol/src/brand.generated.ts"
    command = codegen.brand_values(REPO)["command"]
    changed.write_text(changed.read_text(encoding="utf-8").replace(command, "other"))
    assert codegen.main([*root, "--check"]) == 1
    drift = capsys.readouterr().out.splitlines()
    assert [line.partition(":")[0] for line in drift] == [
        "packages/protocol/src/brand.generated.ts"
    ]
    changed.unlink()
    assert codegen.main([*root, "--check"]) == 1


def test_a_new_name_reaches_the_window_and_nothing_else_there_changes(tmp_path: Path) -> None:
    """The settings of the desktop program are the one file with the name that has other lines."""
    root = copy_brand(tmp_path)
    window = root / codegen.WINDOW
    window.parent.mkdir(parents=True)
    before = (REPO / codegen.WINDOW).read_text(encoding="utf-8")
    window.write_text(before, encoding="utf-8")
    values = codegen.brand_values(REPO)
    brand = (root / "brand.toml").read_text(encoding="utf-8")
    # The signs that a name in quotes and the replacement of a pattern have for themselves are signs of the name here.
    name = 'Βράχος "c\\1k\\b"'
    for old, new in ((values["name"], name), (values["bundle_id"], "dev.localhost.rock")):
        brand = brand.replace(codegen.quote(old), codegen.quote(new))
    (root / "brand.toml").write_text(brand, encoding="utf-8")
    assert codegen.main(["--root", str(root)]) == 0
    assert codegen.main(["--root", str(root), "--check"]) == 0
    after = window.read_text(encoding="utf-8")
    assert json.loads(after) == json.loads(before) | {
        "productName": name,
        "identifier": "dev.localhost.rock",
    }
    changed = [a for a, b in zip(before.splitlines(), after.splitlines(), strict=True) if a != b]
    assert len(changed) == 2
    # Without the line there is no place for the name, and nobody would notice it.
    window.write_text(after.replace("productName", "product"), encoding="utf-8")
    assert codegen.main(["--root", str(root), "--check"]) == 2


def test_brand_without_a_name_is_refused(tmp_path: Path) -> None:
    (tmp_path / "brand.toml").write_text('command = "x"\n', encoding="utf-8")
    assert codegen.main(["--root", str(tmp_path), "--check"]) == 2


def test_the_name_appears_in_no_code_identifier() -> None:
    """A rename touches brand.toml and generated files only (plan §2.2 O1)."""
    word = codegen.brand_values(REPO)["name"]
    offenders = [
        path.relative_to(REPO).as_posix()
        for folder in ("crates", "packages", "python", "apps", "scripts")
        for path in (REPO / folder).rglob("*")
        if path.suffix in {".rs", ".ts", ".tsx", ".py", ".sh"}
        and "node_modules" not in path.parts
        and "generated" not in path.name
        and re.search(word, path.read_text(encoding="utf-8"), re.IGNORECASE)
    ]
    assert offenders == []


PRIVATE = """# Plan

Text.

## Appendix F · Evidence

Public.

### Local measurements (private, replace before publishing)

| F036 · 273 task pairs | secret |

## Appendix H · Contracts

```bash
## Appendix G is only a comment here
```

## Appendix G · Local Notes (DELETE BEFORE PUBLISHING)

- /private/place

### Start command

more
"""


def test_private_parts_are_cut() -> None:
    public = public_plan.make_public(PRIVATE)
    assert (
        "secret" not in public and "/private/place" not in public and "Start command" not in public
    )
    assert all(text in public for text in ("Public.", "Appendix H", "only a comment here"))


def test_private_parts_are_recognised() -> None:
    assert len(public_plan.private_parts(PRIVATE)) == 3


def test_public_plan_of_the_repository_is_clean() -> None:
    text = (REPO / "docs/PLAN.md").read_text(encoding="utf-8")
    assert public_plan.private_parts(text) == []
    assert "## Appendix I" in text and "### 19.9" in text
