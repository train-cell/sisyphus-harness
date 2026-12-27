"""The generator: drift, dialect refusals, stale files and the real schema set (plan §5, ADR 0001).

Each test works in its own temporary repository root with a copy of brand.toml, so the real tree is
never written by these tests.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import codegen
import pytest

REPO = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).parent / "fixtures" / "contracts"
REAL_FILES = {
    "ability",
    "arena-run",
    "artifact",
    "change-contract",
    "context-policy",
    "cron",
    "eval",
    "feature-flag",
    "hook",
    "memory",
    "model-profile",
    "organ",
    "place",
    "reuse-manifest",
    "rpc",
    "run",
    "telemetry",
    "tokenizer",
}
GENERATED = (
    "python/harness_protocol/rpc_generated.py",
    "packages/protocol/src/rpc.generated.ts",
    "crates/harness-protocol/src/contracts_generated/rpc_generated.rs",
)


def make_repo(tmp_path: Path, schemas_from: Path) -> tuple[Path, Path]:
    root = tmp_path / "repo"
    root.mkdir()
    shutil.copy(REPO / "brand.toml", root / "brand.toml")
    schemas = tmp_path / "schemas"
    schemas.mkdir()
    for path in schemas_from.glob("*.schema.json"):
        shutil.copy(path, schemas / path.name)
    return root, schemas


def run(root: Path, schemas: Path, *extra: str) -> int:
    return codegen.main(["--root", str(root), "--schemas", str(schemas), *extra])


def test_fixture_outputs_are_written_and_check_clean(tmp_path: Path) -> None:
    root, schemas = make_repo(tmp_path, FIXTURES)
    assert run(root, schemas) == 0
    assert run(root, schemas, "--check") == 0
    for name in GENERATED:
        assert (root / name).is_file(), name


def test_drift_is_found_in_every_generated_file(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """One more line, other line ends, bytes that are not text, an empty file and no file."""
    root, schemas = make_repo(tmp_path, FIXTURES)
    assert run(root, schemas) == 0
    files = sorted(path for path in root.rglob("*") if "generated" in path.name and path.is_file())
    assert len(files) >= 12
    for target in files:
        right = target.read_bytes()
        name = target.relative_to(root).as_posix()
        for wrong in (right + b"\n", right.replace(b"\n", b"\r\n"), b"\xff" + right, b"", None):
            if wrong is None:
                target.unlink()
            else:
                target.write_bytes(wrong)
            capsys.readouterr()
            assert run(root, schemas, "--check") == 1, name
            assert capsys.readouterr().out.startswith(f"{name}: differs"), name
        target.write_bytes(right)
    assert run(root, schemas, "--check") == 0


@pytest.mark.parametrize(
    "name",
    [
        "python/harness_protocol/old_generated.py",
        "python/harness_protocol/sub/old_generated.py",
        "packages/protocol/src/sub/old.generated.ts",
        "crates/harness-protocol/src/contracts_generated/by_hand.rs",
        "crates/harness-protocol/src/contracts_generated/sub/mod.rs",
    ],
)
def test_a_file_without_a_source_is_found_and_removed(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], name: str
) -> None:
    root, schemas = make_repo(tmp_path, FIXTURES)
    assert run(root, schemas) == 0
    hand_written = root / "python/harness_protocol/reader.py"
    hand_written.write_text("kept = True\n", encoding="utf-8")
    extra = root / name
    extra.parent.mkdir(parents=True, exist_ok=True)
    extra.write_text("// left over\n", encoding="utf-8")
    assert run(root, schemas, "--check") == 1
    assert f"{name}: has no source" in capsys.readouterr().out
    assert extra.exists(), "--check writes nothing"
    assert run(root, schemas) == 0
    assert not extra.exists() and hand_written.exists()


@pytest.mark.parametrize(
    "name", ["rpc.schma.json", "notes.txt", "old/rpc.schema.json", "other.SCHEMA.json"]
)
def test_a_stray_file_in_the_schema_folder_is_refused(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], name: str
) -> None:
    """A schema with a typo in its file name would never be generated, and nobody would notice."""
    root, schemas = make_repo(tmp_path, FIXTURES)
    stray = schemas / name
    stray.parent.mkdir(exist_ok=True)
    stray.write_text("{}", encoding="utf-8")
    assert run(root, schemas, "--check") == 2
    assert name.split("/")[0] in capsys.readouterr().err


def test_planted_change_in_a_schema_copy_is_found(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root, schemas = make_repo(tmp_path, FIXTURES)
    assert run(root, schemas) == 0
    path = schemas / "rpc.schema.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["title"] = str(document["title"]) + " (changed)"
    path.write_text(json.dumps(document, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    assert run(root, schemas, "--check") == 1
    assert "rpc_generated" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("edit", "message"),
    [
        ({"format": "email"}, 'format must be "date-time"'),
        ({"pattern": "^\\d+$"}, "escaped"),
    ],
)
def test_keywords_and_patterns_outside_the_dialect_are_refused(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], edit: dict[str, str], message: str
) -> None:
    root, schemas = make_repo(tmp_path, FIXTURES)
    path = schemas / "rpc.schema.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["$defs"]["Label"].update(edit)
    path.write_text(json.dumps(document), encoding="utf-8")
    assert run(root, schemas) == 2
    assert message in capsys.readouterr().err


def test_stale_outputs_are_removed_when_their_schema_goes(tmp_path: Path) -> None:
    root, schemas = make_repo(tmp_path, FIXTURES)
    assert run(root, schemas) == 0
    # Nothing refers to the artifact fixture, so removing it leaves the others valid.
    (schemas / "artifact.schema.json").unlink()
    assert run(root, schemas, "--check") == 1
    assert run(root, schemas) == 0
    assert not (root / "python/harness_protocol/artifact_generated.py").exists()
    assert run(root, schemas, "--check") == 0


def test_an_empty_schema_folder_generates_an_empty_index(tmp_path: Path) -> None:
    root, schemas = make_repo(tmp_path, tmp_path / "nothing")
    assert run(root, schemas) == 0
    assert run(root, schemas, "--check") == 0


def test_the_real_schema_set_has_the_listed_files() -> None:
    folder = REPO / "schemas"
    if not folder.is_dir():
        pytest.fail(
            f"no {folder}: schemas/ is empty or missing; the eighteen contract files are required"
        )
    found = {path.name.removesuffix(".schema.json") for path in folder.glob("*.schema.json")}
    assert found == REAL_FILES
