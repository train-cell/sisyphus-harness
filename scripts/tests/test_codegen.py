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


@pytest.mark.parametrize("name", GENERATED)
def test_planted_drift_in_generated_code_is_found(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], name: str
) -> None:
    root, schemas = make_repo(tmp_path, FIXTURES)
    assert run(root, schemas) == 0
    target = root / name
    target.write_text(target.read_text(encoding="utf-8") + "// planted drift\n", encoding="utf-8")
    assert run(root, schemas, "--check") == 1
    assert Path(name).name in capsys.readouterr().out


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


def test_the_real_schema_set_has_the_sixteen_files() -> None:
    folder = REPO / "schemas"
    if not folder.is_dir():
        pytest.fail(
            f"no {folder}: schemas/ is empty or missing; the sixteen contract files are required"
        )
    found = {path.name.removesuffix(".schema.json") for path in folder.glob("*.schema.json")}
    assert found == REAL_FILES
