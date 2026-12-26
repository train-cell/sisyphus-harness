"""The release build as a whole: the files, the check of each, the formula, the signing steps
(plan section 16.6, card M8.1, order points 1, 7 and 8)."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

import pytest
import sign
from archive import check_sum
from conftest_archive import DEBUG_KERNEL
from release import build
from sbom import not_read_here, packages_of

from conftest import ROOT


@pytest.fixture(scope="module")
def dist(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Path]:
    out = tmp_path_factory.mktemp("dist") / "release"
    return build(ROOT, DEBUG_KERNEL, out, version="0.1.0")


def test_the_build_writes_the_archive_the_sums_and_the_kit(dist: dict[str, Path]) -> None:
    check_sum(dist["archive"], dist["sums"])
    lines = dist["sums"].read_text(encoding="utf-8").splitlines()
    assert lines[0].endswith(dist["archive"].name)
    assert dist["archive"].name.endswith("-macos-arm64.tar.gz")
    for name in ("installer.py", "lifecycle.py", "archive.py", "contents.py", "manifest.toml"):
        assert dist[name].is_file()
        assert any(line.endswith(f"  {name}") for line in lines)


def test_the_sbom_lists_every_package_of_the_licence_gate(dist: dict[str, Path]) -> None:
    document = json.loads(dist["sbom"].read_text(encoding="utf-8"))
    assert document["bomFormat"] == "CycloneDX"
    assert document["specVersion"] == "1.5"
    components = document["components"]
    assert len(components) == len(packages_of(ROOT)) + len(not_read_here(ROOT))
    assert all(component["purl"].startswith("pkg:") for component in components)
    assert all(component["licenses"] for component in components)


def test_the_provenance_says_local_and_not_signed(dist: dict[str, Path]) -> None:
    document = json.loads(dist["provenance"].read_text(encoding="utf-8"))
    assert document["note"] == "local, not signed"
    assert document["predicateType"] == "https://slsa.dev/provenance/v1"
    assert document["predicate"]["runDetails"]["builder"]["id"] == "local, not signed"
    digest = document["subject"][0]["digest"]["sha256"]
    assert digest == dist["sums"].read_text(encoding="utf-8").split()[0]


def test_the_notices_name_every_component(dist: dict[str, Path]) -> None:
    lines = dist["notices"].read_text(encoding="utf-8").splitlines()
    assert len([line for line in lines if "@" in line]) == len(packages_of(ROOT))


def test_the_formula_has_the_digest_of_the_archive_and_is_syntax_checked(
    dist: dict[str, Path],
) -> None:
    formula = dist["formula"]
    text = formula.read_text(encoding="utf-8")
    assert dist["sums"].read_text(encoding="utf-8").split()[0] in text
    assert f'write_exec_script libexec/"bin/{formula.stem}"' in text
    done = subprocess.run(
        ["/usr/bin/ruby", "-c", str(formula)], capture_output=True, text=True, check=False
    )
    assert done.returncode == 0, done.stderr
    assert "Syntax OK" in done.stdout


def test_signing_stops_with_a_text_when_the_identity_is_missing(
    dist: dict[str, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv(sign.IDENTITY, raising=False)
    assert sign.main(["--dist", str(dist["sums"].parent), "--dry-run"]) == 3
    assert "Nothing was signed" in capsys.readouterr().err


def test_the_dry_run_prints_each_command_and_runs_none(
    dist: dict[str, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(sign.IDENTITY, "a test name, not a certificate")
    assert sign.main(["--dist", str(dist["sums"].parent), "--dry-run"]) == 0
    printed = capsys.readouterr().out.splitlines()
    assert any(line.startswith("would run: codesign --force") for line in printed)
    assert any("notarytool submit" in line for line in printed)
    assert len(printed) == 4


def test_the_real_run_is_refused_here(
    dist: dict[str, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(sign.IDENTITY, "a test name, not a certificate")
    assert sign.main(["--dist", str(dist["sums"].parent), "--execute"]) == 3
    assert "ERR_NOT_HERE" in capsys.readouterr().err


def test_a_key_made_for_the_test_signs_and_a_change_is_seen(
    dist: dict[str, Path], tmp_path: Path
) -> None:
    signature = sign.sign_with_test_key(dist["sums"], tmp_path)
    public = tmp_path / "test-key.pub.pem"
    tampered = tmp_path / "SHA256SUMS.changed"
    tampered.write_bytes(dist["sums"].read_bytes() + b" ")
    bad = subprocess.run(
        [
            "openssl",
            "dgst",
            "-sha256",
            "-verify",
            str(public),
            "-signature",
            str(signature),
            str(tampered),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad.returncode != 0


def test_the_sbom_agrees_with_the_licence_gate_on_the_count(dist: dict[str, Path]) -> None:
    gate = subprocess.run(
        [
            str(ROOT / ".venv" / "bin" / "python"),
            str(ROOT / "scripts" / "licenses.py"),
            "--root",
            str(ROOT),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert gate.returncode == 0, gate.stderr
    counted = re.search(r"(\d+) package\(s\)\s*$", gate.stdout + gate.stderr, re.MULTILINE)
    assert counted is not None, gate.stdout[-300:]
    assert len(packages_of(ROOT)) == int(counted.group(1))
    document = json.loads(dist["sbom"].read_text(encoding="utf-8"))
    read = [c for c in document["components"] if "harness:licence-read" not in json.dumps(c)]
    assert len(read) == int(counted.group(1))
