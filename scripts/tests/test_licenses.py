"""The license gate refuses unclear or forbidden licenses and unlisted reused files."""

import json
from pathlib import Path

import licenses
import pytest
from harness_dev import packages
from harness_dev.repo import CheckError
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
    problems = licenses.check_packages([packages.Package("npm", "x", "1.0.0", None)], POLICY)
    assert problems == ["npm:x@1.0.0: no license information"]


def test_clarified_package_uses_the_reviewed_license() -> None:
    package = packages.Package("npm", "x", "1.0.0", None)
    reviewed = licenses.LicensePolicy(
        POLICY.copied, POLICY.dependency, {("npm", "x", "1.0.0"): "MIT"}
    )
    assert licenses.check_packages([package], reviewed) == []


def python_package(root: Path, name: str, *lines: str) -> None:
    folder = root / f".venv/lib/python3.12/site-packages/{name}-1.0.dist-info"
    folder.mkdir(parents=True)
    head = ["Metadata-Version: 2.4", f"Name: {name}", "Version: 1.0", *lines]
    (folder / "METADATA").write_text("\n".join(head) + "\n\n", encoding="utf-8")


OSI = "Classifier: License :: OSI Approved"


@pytest.mark.parametrize(
    ("lines", "allowed"),
    [
        (["License-Expression: MIT"], True),
        ([f"{OSI} :: MIT License"], True),
        (["License: MIT License", f"{OSI} :: MIT License"], True),
        (["License: Apache License, Version 2.0"], True),
        (["License: BSD", f"{OSI} :: BSD License"], True),
        (["License: MIT", OSI], True),
        ([f"{OSI} :: MIT License", f"{OSI} :: GNU Affero General Public License v3"], False),
        (["License: GPL-3.0-only", f"{OSI} :: BSD License"], False),
        ([f"{OSI} :: MIT License", "Classifier: License :: Other/Proprietary License"], False),
        (["License: see the file"], False),
        ([OSI], False),
        ([], False),
    ],
)
def test_all_license_fields_of_a_python_package_count(
    tmp_path: Path, lines: list[str], allowed: bool
) -> None:
    (tmp_path / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
    python_package(tmp_path, "thing", *lines)
    problems = licenses.check_packages(packages.python_packages(tmp_path), POLICY)
    assert (problems == []) is allowed, problems


def npm_package(modules: Path, title: str, /, **data: object) -> Path:
    folder = modules / title
    folder.mkdir(parents=True)
    (folder / "package.json").write_text(json.dumps(data), encoding="utf-8")
    return folder


@pytest.fixture
def npm_root(tmp_path: Path) -> Path:
    (tmp_path / "package.json").write_text("{}", encoding="utf-8")
    write_lock(tmp_path, "a@1.0.0")
    return tmp_path


def write_lock(root: Path, *names: str) -> None:
    first = "---\nlockfileVersion: '9.0'\n\npackages:\n\n  pnpm@1.0.0:\n    resolution: {}\n\n"
    blocks = "".join(f"  '{name}':\n    resolution: {{}}\n\n" for name in names)
    text = f"{first}---\nlockfileVersion: '9.0'\n\npackages:\n\n{blocks}snapshots:\n"
    (root / "pnpm-lock.yaml").write_text(text, encoding="utf-8")


def npm_store(root: Path, name: str = "a") -> Path:
    return root / f"node_modules/.pnpm/{name}@1.0.0/node_modules"


@pytest.mark.parametrize(
    ("data", "allowed"),
    [
        ({"license": "MIT"}, True),
        ({"license": {"type": "MIT"}}, True),
        ({"licenses": [{"type": "MIT"}]}, True),
        ({"licenses": ["MIT", "ISC"]}, True),
        ({"license": "(MIT OR GPL-3.0-only)", "licenses": [{"type": "MIT"}]}, True),
        ({"licenses": [{"type": "MIT"}, {"type": "GPL-3.0-only"}]}, False),
        ({"license": "MIT", "licenses": [{"type": "GPL-3.0-only"}]}, False),
        ({"licenses": [{"type": "MIT"}, {"url": "x"}]}, False),
        ({}, False),
    ],
)
def test_all_license_fields_of_an_npm_package_count(
    npm_root: Path, data: dict[str, object], allowed: bool
) -> None:
    npm_package(npm_store(npm_root), "a", name="a", version="1.0.0", **data)
    problems = licenses.check_packages(packages.npm_packages(npm_root), POLICY)
    assert (problems == []) is allowed, problems


def test_a_package_inside_another_package_is_checked(npm_root: Path) -> None:
    outer = npm_package(npm_store(npm_root), "a", name="a", version="1.0.0", license="MIT")
    inner = npm_package(outer / "node_modules", "@x/b", name="@x/b", version="2.0.0", license="ISC")
    npm_package(inner / "node_modules", "c", license="GPL-3.0-only")
    problems = licenses.check_packages(packages.npm_packages(npm_root), POLICY)
    assert problems == ["npm:c@unknown: license 'GPL-3.0-only' is not allowed"]


def test_a_locked_package_that_is_not_installed_is_not_a_pass(npm_root: Path) -> None:
    npm_package(npm_store(npm_root), "a", name="a", version="1.0.0", license="MIT")
    write_lock(npm_root, "a@1.0.0", "@x/lost@2.0.0")
    with pytest.raises(CheckError, match="@x/lost"):
        packages.npm_packages(npm_root)


def test_packages_for_other_systems_are_counted_and_not_hidden(npm_root: Path) -> None:
    npm_package(npm_store(npm_root), "a", name="a", version="1.0.0", license="MIT")
    write_lock(npm_root, "a@1.0.0", "win@1.0.0")
    lock = npm_root / "pnpm-lock.yaml"
    text = lock.read_text(encoding="utf-8").replace(
        "'win@1.0.0':\n    resolution: {}\n", "'win@1.0.0':\n    resolution: {}\n    os: [win32]\n"
    )
    lock.write_text(text, encoding="utf-8")
    assert len(packages.npm_packages(npm_root)) == 1
    assert packages.not_installed_here(npm_root) == ["npm:win@1.0.0"]


UV_LOCK = """
version = 1
[[package]]
name = "harness-python"
version = "0.1.0"
source = { editable = "." }
dependencies = [{ name = "thing" }, { name = "winonly", marker = "sys_platform == 'win32'" }]
[package.dev-dependencies]
dev = [{ name = "tester" }]
[[package]]
name = "thing"
version = "1.0"
dependencies = [{ name = "deep-one" }]
[[package]]
name = "deep-one"
version = "1.0"
[[package]]
name = "tester"
version = "1.0"
[[package]]
name = "winonly"
version = "1.0"
"""


def test_a_python_environment_with_lost_packages_is_not_a_pass(tmp_path: Path) -> None:
    (tmp_path / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
    (tmp_path / "uv.lock").write_text(UV_LOCK, encoding="utf-8")
    for name in ("thing", "Deep_One"):
        python_package(tmp_path, name, "License-Expression: MIT")
    with pytest.raises(CheckError, match="tester"):
        packages.python_packages(tmp_path)
    python_package(tmp_path, "tester", "License-Expression: MIT")
    assert len(packages.python_packages(tmp_path)) == 3
    assert packages.not_installed_here(tmp_path) == ["python:winonly@1.0"]


def test_an_empty_python_environment_is_not_a_pass(tmp_path: Path) -> None:
    (tmp_path / "pyproject.toml").write_text("[project]\n", encoding="utf-8")
    (tmp_path / ".venv/lib/python3.12/site-packages").mkdir(parents=True)
    with pytest.raises(CheckError):
        packages.python_packages(tmp_path)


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


def problems_of(root: Path, capsys: pytest.CaptureFixture[str]) -> list[str]:
    code = gate(root)
    lines = capsys.readouterr().out.splitlines()
    assert code == (1 if lines else 0)
    return lines


def add(root: Path, name: str, text: str | bytes) -> None:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode() if isinstance(text, str) else text)


@pytest.mark.parametrize(
    "notice",
    [
        "// Copyright (c) 2024 Someone Else",
        "// Copyright (C) Someone Else",
        "// Copyright 2019-2024 Someone Else",
        "// Copyright Someone Else and others",
        "// \u00a9 2023 Someone Else",
        "/* (c) 2023 Someone Else */",
        "// SPDX-FileCopyrightText: Someone Else",
        "// SPDX-License-Identifier: GPL-3.0-only",
        "// SPDX-License-Identifier: Apache-2.0",
        "// Licensed under the Apache License, Version 2.0",
        " * GNU Affero General Public License for more details.",
        "// All rights reserved.",
        "// Ported from https://github.com/example/thing",
        "// This part is adapted from codex.",
    ],
)
def test_foreign_notice_outside_vendor_needs_an_entry(
    sandbox_repo: Path, capsys: pytest.CaptureFixture[str], notice: str
) -> None:
    # Far below the first lines: a copied function in the middle of a file counts too.
    add(sandbox_repo, "packages/x.ts", "export {};\n" * 100 + notice + "\n")
    assert problems_of(sandbox_repo, capsys) == [
        "packages/x.ts: carries another project's notice but has no manifest entry"
    ]


def test_ordinary_text_is_not_a_foreign_notice(
    sandbox_repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    lines = [
        "// SPDX-License-Identifier: MIT",
        "// Copyright (c) 2026 The project contributors",
        "// The value is copied from the index and derived from the plan.",
        "// The copyright of a page stays with its author.",
        "// Licensed under the MIT license.",
        "const c = f(c) + 2024;",
    ]
    add(sandbox_repo, "packages/x.ts", "\n".join(lines))
    assert problems_of(sandbox_repo, capsys) == []


@pytest.mark.parametrize(
    "name", ["Vendor/a.ts", "packages/x/vendor/a.ts", "crates/x/third_party/a.rs"]
)
def test_reused_folders_are_known_in_every_place(
    sandbox_repo: Path, capsys: pytest.CaptureFixture[str], name: str
) -> None:
    add(sandbox_repo, name, "x\n")
    assert problems_of(sandbox_repo, capsys) == [
        f"{name}: reused file without an entry in reuse/MANIFEST.toml"
    ]


def edit_manifest(root: Path, old: str, new: str) -> None:
    path = root / "reuse/MANIFEST.toml"
    text = path.read_text(encoding="utf-8")
    assert old in text
    path.write_text(text.replace(old, new), encoding="utf-8")


@pytest.mark.parametrize(
    ("old", "new", "message"),
    [
        ("12bc72fe59d0c859a9e7f90e0827c92397582ec8", "main", "commit of pi is not a full commit"),
        (
            'path = "vendor/thing/a.ts"',
            'path = "../outside.ts"',
            "is not a file of this repository",
        ),
        ('path = "vendor/thing/a.ts"', 'path = ".cache/a.ts"', "is not a file of this repository"),
        (
            'notice_file = "reuse/licenses/codex-NOTICE.txt"\n',
            "",
            "source codex has no notice_file",
        ),
        (
            'commit = "12bc72fe59d0c859a9e7f90e0827c92397582ec8"\n',
            "",
            "source pi has no commit and no version",
        ),
    ],
)
def test_a_wrong_manifest_entry_fails(
    sandbox_repo: Path, capsys: pytest.CaptureFixture[str], old: str, new: str, message: str
) -> None:
    add_vendored(sandbox_repo, listed=True)
    add(sandbox_repo.parent, "outside.ts", "export const a = 1;\n")
    add(sandbox_repo, ".cache/a.ts", "export const a = 1;\n")
    (sandbox_repo / ".git/info/exclude").write_text(".cache\n", encoding="utf-8")
    edit_manifest(sandbox_repo, old, new)
    assert any(message in line for line in problems_of(sandbox_repo, capsys))


def test_a_source_may_name_a_released_version_instead_of_a_commit(
    sandbox_repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    add_vendored(sandbox_repo, listed=True)
    old = 'commit = "12bc72fe59d0c859a9e7f90e0827c92397582ec8"'
    edit_manifest(sandbox_repo, old, 'version = "1.11.0"')
    assert not [line for line in problems_of(sandbox_repo, capsys) if "source pi" in line]
    licenses.main(["--root", str(sandbox_repo), "--only", "manifest", "--write-notices"])
    notices = (sandbox_repo / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    assert "- Version: `1.11.0`" in notices and "- Commit:" not in notices


def test_apache_code_keeps_its_notice_and_says_that_it_was_changed(
    sandbox_repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Apache-2.0 section 4 (b) and (d), plan §3.2 point 4."""
    add_vendored(sandbox_repo, listed=True)
    edit_manifest(sandbox_repo, 'source = "pi"', 'source = "codex"')
    edit_manifest(sandbox_repo, 'method = "copied"', 'method = "ported"')
    text = "\n".join(problems_of(sandbox_repo, capsys))
    assert "vendor/thing/a.ts must say in its first lines that it was changed from codex" in text
    add(sandbox_repo, "vendor/thing/a.ts", "// Ported from codex and changed.\nexport {};\n")
    assert licenses.main(["--root", str(sandbox_repo), "--only", "manifest", "--refresh"]) == 0
    capsys.readouterr()
    assert problems_of(sandbox_repo, capsys) == []
    notices = (sandbox_repo / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    upstream = (REPO / "reuse/licenses/codex-NOTICE.txt").read_text(encoding="utf-8").strip()
    assert upstream.startswith("OpenAI Codex\n") and upstream in notices


ASSET = """
[[asset]]
path = "apps/web/public/*"
origin = "https://example.com/font"
license = "{license}"
"""


@pytest.mark.parametrize(
    ("name", "license_name", "message"),
    [
        ("a.woff2", None, "has no [[asset]] entry"),
        ("a.svg", None, "has no [[asset]] entry"),
        ("a.csv", None, "has no [[asset]] entry"),
        ("tool.unknown", None, "has no [[asset]] entry"),
        ("a.woff2", "OFL-1.1", None),
        ("a.png", "CC0-1.0", None),
        ("a.png", "OFL-1.1", "is not allowed"),
        ("a.png", "MPL-2.0", "is not allowed"),
        ("a.png", "CC-BY-NC-4.0", "is not allowed"),
        ("a.gguf", "MIT", "model weights"),
        ("a.safetensors", "MIT", "model weights"),
    ],
)
def test_fonts_pictures_and_data_need_an_origin_and_a_license(
    sandbox_repo: Path,
    capsys: pytest.CaptureFixture[str],
    name: str,
    license_name: str | None,
    message: str | None,
) -> None:
    add(sandbox_repo, f"apps/web/public/{name}", b"\x00\x01\x02\xff" * 30)
    if license_name:
        with (sandbox_repo / "reuse/MANIFEST.toml").open("a", encoding="utf-8") as handle:
            handle.write(ASSET.format(license=license_name))
    found = problems_of(sandbox_repo, capsys)
    assert len(found) == (1 if message else 0), found
    assert not message or message in found[0]


def test_an_asset_entry_needs_all_facts_and_a_file(
    sandbox_repo: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    with (sandbox_repo / "reuse/MANIFEST.toml").open("a", encoding="utf-8") as handle:
        handle.write('\n[[asset]]\npath = "apps/*.png"\nlicense = "MIT"\n')
    text = "\n".join(problems_of(sandbox_repo, capsys))
    assert "asset apps/*.png has no origin" in text
    assert "asset apps/*.png matches no file" in text


def test_stale_notices_fail(sandbox_repo: Path) -> None:
    assert gate(sandbox_repo) == 0
    (sandbox_repo / "THIRD_PARTY_NOTICES.md").write_text("old", encoding="utf-8")
    assert licenses.main(["--root", str(sandbox_repo), "--only", "manifest"]) == 1


def test_missing_policy_is_not_a_pass(sandbox_repo: Path) -> None:
    (sandbox_repo / "policy" / "licenses.toml").unlink()
    assert gate(sandbox_repo) == 2
