"""The license gate refuses unclear or forbidden licenses and unlisted reused files."""

from pathlib import Path

import licenses
import pytest
from harness_dev.spdx import SpdxError, is_allowed

REPO = Path(__file__).resolve().parents[2]
POLICY = licenses.LicensePolicy.load(REPO / "policy" / "licenses.toml")


@pytest.mark.parametrize(
    "expression",
    [
        "MIT",
        "MIT OR Apache-2.0",
        "MIT/Apache-2.0",
        "GPL-3.0-only OR MIT",
        "(MIT OR Apache-2.0) AND Unicode-3.0",
        "Apache-2.0 WITH LLVM-exception",
        "MPL-2.0",
    ],
)
def test_allowed_dependency(expression: str) -> None:
    assert is_allowed(expression, POLICY.dependency)


@pytest.mark.parametrize(
    "expression",
    [
        "GPL-3.0-only",
        "AGPL-3.0-or-later",
        "LGPL-3.0-only",
        "MIT AND GPL-2.0-only",
        "BUSL-1.1",
        "UNLICENSED",
        "Sustainable-Use-1.0",
        "GPL-2.0-only WITH Classpath-exception-2.0",
    ],
)
def test_forbidden_dependency(expression: str) -> None:
    assert not is_allowed(expression, POLICY.dependency)


@pytest.mark.parametrize("expression", ["", "MIT OR", "(MIT", "MIT Apache-2.0", "SEE LICENSE IN x"])
def test_unclear_expression_is_an_error(expression: str) -> None:
    with pytest.raises(SpdxError):
        is_allowed(expression, POLICY.dependency)


def test_copying_is_stricter_than_depending() -> None:
    assert is_allowed("MPL-2.0", POLICY.dependency)
    assert not is_allowed("MPL-2.0", POLICY.copied)


def test_package_without_license_is_reported() -> None:
    problems = licenses.check_packages([licenses.Package("npm", "x", "1.0.0", None)], POLICY)
    assert problems == ["npm:x@1.0.0: no license information"]


def test_clarified_package_uses_the_reviewed_license() -> None:
    package = licenses.Package("npm", "x", "1.0.0", None)
    reviewed = licenses.LicensePolicy(
        POLICY.copied, POLICY.dependency, {("npm", "x", "1.0.0"): "MIT"}
    )
    assert licenses.check_packages([package], reviewed) == []


def add_vendored(root: Path, listed: bool) -> None:
    target = root / "vendor" / "thing" / "a.ts"
    target.parent.mkdir(parents=True)
    target.write_text("export const a = 1;\n", encoding="utf-8")
    if listed:
        with (root / "reuse" / "MANIFEST.toml").open("a", encoding="utf-8") as handle:
            handle.write(
                '\n[[file]]\nsource = "pi"\noriginal = "a.ts"\npath = "vendor/thing/a.ts"\n'
                f'method = "copied"\nsha256 = "{licenses.digest(target)}"\nchanges = "None."\n'
            )


def gate(root: Path) -> int:
    return licenses.main(["--root", str(root), "--only", "manifest", "--write-notices"])


def test_unlisted_reused_file_fails(sandbox_repo: Path) -> None:
    add_vendored(sandbox_repo, listed=False)
    assert gate(sandbox_repo) == 1


def test_listed_reused_file_passes_and_gets_a_notice(sandbox_repo: Path) -> None:
    add_vendored(sandbox_repo, listed=True)
    assert gate(sandbox_repo) == 0
    notices = (sandbox_repo / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    assert "vendor/thing/a.ts" in notices and "Earendil" in notices


def test_changed_reused_file_fails_until_it_is_recorded(sandbox_repo: Path) -> None:
    add_vendored(sandbox_repo, listed=True)
    (sandbox_repo / "vendor/thing/a.ts").write_text("export const a = 2;\n", encoding="utf-8")
    assert gate(sandbox_repo) == 1
    assert licenses.main(["--root", str(sandbox_repo), "--only", "manifest", "--refresh"]) == 0


def test_foreign_notice_outside_vendor_needs_an_entry(sandbox_repo: Path) -> None:
    source = sandbox_repo / "packages" / "x.ts"
    source.parent.mkdir()
    source.write_text("// Copyright (c) 2024 Someone Else\nexport {};\n", encoding="utf-8")
    assert gate(sandbox_repo) == 1


def test_stale_notices_fail(sandbox_repo: Path) -> None:
    assert gate(sandbox_repo) == 0
    (sandbox_repo / "THIRD_PARTY_NOTICES.md").write_text("old", encoding="utf-8")
    assert licenses.main(["--root", str(sandbox_repo), "--only", "manifest"]) == 1


def test_missing_policy_is_not_a_pass(sandbox_repo: Path) -> None:
    (sandbox_repo / "policy" / "licenses.toml").unlink()
    assert gate(sandbox_repo) == 2
