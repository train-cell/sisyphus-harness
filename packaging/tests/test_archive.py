"""Checks before anything is unpacked: sums, paths, links, duplicates (plan §16.6, card M8.1)."""

from __future__ import annotations

import io
import json
import tarfile
from pathlib import Path

import pytest
from archive import (
    entries,
    extract,
    private_copy,
    read_member,
    read_sums,
    release_facts,
)
from contents import Refused

GREEK_DIR = "packages/cli/src/ελληνικά φάκελος/αρχείο.ts"


def tar_of(path: Path, items: list[tuple[str, bytes, bytes, str]]) -> Path:
    """Writes a tar.gz with the given (name, type, data, link target) items. Test data only."""
    with tarfile.open(path, "w:gz") as tar:
        for name, kind, data, link in items:
            info = tarfile.TarInfo(name)
            info.type = kind
            if kind == tarfile.REGTYPE:
                info.size = len(data)
            if link:
                info.linkname = link
            tar.addfile(info, io.BytesIO(data) if kind == tarfile.REGTYPE else None)
    return path


def sums_of(archive: Path, digest: str) -> Path:
    sums = archive.with_name("SHA256SUMS")
    sums.write_text(f"{digest}  {archive.name}\n", encoding="utf-8")
    return sums


def test_a_wrong_sum_stops_before_anything_is_read(tmp_path: Path) -> None:
    archive = tar_of(tmp_path / "a.tar.gz", [("brand.toml", tarfile.REGTYPE, b"x", "")])
    sums = sums_of(archive, "0" * 64)
    with pytest.raises(Refused) as caught, private_copy(archive, sums):
        raise AssertionError("an archive with a wrong sum was given to its reader")
    assert caught.value.code == "ERR_SUM"


def test_the_right_sum_passes_and_is_read_back(tmp_path: Path) -> None:
    import hashlib

    archive = tar_of(tmp_path / "a.tar.gz", [("brand.toml", tarfile.REGTYPE, b"x", "")])
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    sums = sums_of(archive, digest)
    with private_copy(archive, sums) as (copy, seen):
        assert (copy.read_bytes(), seen) == (archive.read_bytes(), digest)
    assert read_sums(sums) == {archive.name: digest}


@pytest.mark.parametrize(
    ("name", "kind", "link", "code"),
    [
        ("../evil.txt", tarfile.REGTYPE, "", "ERR_UNSAFE"),
        ("/etc/evil.txt", tarfile.REGTYPE, "", "ERR_UNSAFE"),
        ("bin/../../evil.txt", tarfile.REGTYPE, "", "ERR_UNSAFE"),
        ("bin/link", tarfile.SYMTYPE, "/etc/passwd", "ERR_UNSAFE"),
        ("bin/hard", tarfile.LNKTYPE, "brand.toml", "ERR_UNSAFE"),
        ("bin/dev", tarfile.CHRTYPE, "", "ERR_UNSAFE"),
        ("docs/guide.md", tarfile.REGTYPE, "", "ERR_OUTSIDE"),
        ("packages/cli/src/test/a.ts", tarfile.REGTYPE, "", "ERR_FORBIDDEN"),
    ],
)
def test_an_unsafe_member_stops_the_install(
    tmp_path: Path, name: str, kind: bytes, link: str, code: str
) -> None:
    archive = tar_of(
        tmp_path / "a.tar.gz",
        [("brand.toml", tarfile.REGTYPE, b"x", ""), (name, kind, b"y", link)],
    )
    with pytest.raises(Refused) as caught:
        entries(archive)
    assert caught.value.code == code
    assert not (tmp_path / "out").exists()


def test_a_second_file_of_the_same_name_stops_the_install(tmp_path: Path) -> None:
    archive = tar_of(
        tmp_path / "a.tar.gz",
        [
            ("brand.toml", tarfile.REGTYPE, b"one", ""),
            ("brand.toml", tarfile.REGTYPE, b"two", ""),
        ],
    )
    with pytest.raises(Refused) as caught:
        entries(archive)
    assert caught.value.code == "ERR_DUPLICATE"


def test_greek_and_spaced_names_are_read_and_extracted(tmp_path: Path) -> None:
    archive = tar_of(
        tmp_path / "a.tar.gz",
        [
            ("brand.toml", tarfile.REGTYPE, b"name = 'x'\n", ""),
            (GREEK_DIR, tarfile.REGTYPE, b"export {};\n", ""),
        ],
    )
    names = [entry.name for entry in entries(archive)]
    assert names == ["brand.toml", GREEK_DIR]
    assert read_member(archive, GREEK_DIR) == b"export {};\n"
    dest = tmp_path / "out dir ελληνικά"
    extract(archive, dest)
    assert (dest / GREEK_DIR).read_bytes() == b"export {};\n"


@pytest.mark.parametrize(
    "text",
    [
        "../../x",
        "/abs/1.0.0",
        "",
        "1.0",
        "1.0.0/../x",
        "1.0.0\n",
        "1.0.0 ",
        "a" * 300,
        "1.0.0-beta",
    ],
)
def test_a_version_that_is_not_n_n_n_is_refused(tmp_path: Path, text: str) -> None:
    archive = tar_of(
        tmp_path / "a.tar.gz",
        [("release.json", tarfile.REGTYPE, json.dumps({"version": text}).encode(), "")],
    )
    with pytest.raises(Refused) as caught:
        release_facts(archive)
    assert caught.value.code == "ERR_VERSION"


def test_a_plain_version_is_read(tmp_path: Path) -> None:
    facts = b'{"version": "10.20.30", "platform": "macos-arm64", "program_schema": 1}'
    archive = tar_of(
        tmp_path / "a.tar.gz",
        [("release.json", tarfile.REGTYPE, facts, "")],
    )
    assert release_facts(archive).version == "10.20.30"


@pytest.mark.parametrize(
    ("name", "code"),
    [
        ("./brand.toml", "ERR_UNSAFE"),
        ("packages/cli/./a.ts", "ERR_UNSAFE"),
        ("packages/cli/src/tab\tname.ts", "ERR_UNSAFE"),
        ("packages/cli/src/line\nbreak.ts", "ERR_UNSAFE"),
        ("packages/cli/src/bell\x07.ts", "ERR_UNSAFE"),
    ],
)
def test_a_name_that_is_not_a_plain_path_is_refused(tmp_path: Path, name: str, code: str) -> None:
    archive = tar_of(
        tmp_path / "a.tar.gz",
        [("brand.toml", tarfile.REGTYPE, b"x", ""), (name, tarfile.REGTYPE, b"y", "")],
    )
    with pytest.raises(Refused) as caught:
        entries(archive)
    assert caught.value.code == code


def test_names_that_are_one_file_on_macos_are_one_name(tmp_path: Path) -> None:
    import unicodedata

    nfc = "packages/cli/src/ελληνικά.ts"
    nfd = unicodedata.normalize("NFD", nfc)
    cases = [
        [
            ("packages/cli/src/Index.ts", tarfile.REGTYPE, b"a", ""),
            ("packages/cli/src/index.ts", tarfile.REGTYPE, b"b", ""),
        ],
        [(nfc, tarfile.REGTYPE, b"a", ""), (nfd, tarfile.REGTYPE, b"b", "")],
        [
            ("packages/cli/src/a", tarfile.REGTYPE, b"a", ""),
            ("packages/cli/src/a/b.ts", tarfile.REGTYPE, b"b", ""),
        ],
    ]
    for number, items in enumerate(cases):
        archive = tar_of(tmp_path / f"case{number}.tar.gz", items)
        with pytest.raises(Refused) as caught:
            entries(archive)
        assert caught.value.code == "ERR_DUPLICATE"


def test_a_setuid_or_setgid_member_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "a.tar.gz"
    with tarfile.open(path, "w:gz") as tar:
        info = tarfile.TarInfo("bin/tool")
        info.mode = 0o4755
        info.size = 1
        tar.addfile(info, io.BytesIO(b"x"))
    with pytest.raises(Refused) as caught:
        entries(path)
    assert caught.value.code == "ERR_UNSAFE"


def test_a_member_count_or_size_over_the_limit_is_refused(tmp_path: Path) -> None:
    from archive import Limits

    archive = tar_of(
        tmp_path / "a.tar.gz",
        [
            ("brand.toml", tarfile.REGTYPE, b"0123456789" * 3, ""),
            ("packages/cli/src/b.ts", tarfile.REGTYPE, b"x", ""),
        ],
    )
    with pytest.raises(Refused) as too_many:
        entries(archive, limits=Limits(files=1, file_bytes=100, total_bytes=1000))
    assert too_many.value.code == "ERR_LIMIT"
    with pytest.raises(Refused) as too_big:
        entries(archive, limits=Limits(files=10, file_bytes=10, total_bytes=1000))
    assert too_big.value.code == "ERR_LIMIT"
    with pytest.raises(Refused) as total:
        entries(archive, limits=Limits(files=10, file_bytes=100, total_bytes=20))
    assert total.value.code == "ERR_LIMIT"


def test_the_checked_copy_is_what_is_read_after_the_check(tmp_path: Path) -> None:
    import hashlib

    archive = tar_of(tmp_path / "a.tar.gz", [("brand.toml", tarfile.REGTYPE, b"name = 'x'\n", "")])
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    sums = sums_of(archive, digest)
    with private_copy(archive, sums) as (copy, copied_digest):
        assert copied_digest == digest
        archive.write_bytes(b"not an archive any more")
        assert read_member(copy, "brand.toml") == b"name = 'x'\n"


def test_only_the_vendored_package_of_the_program_is_inside_vendor(tmp_path: Path) -> None:
    ok = tar_of(
        tmp_path / "ok.tar.gz",
        [
            ("brand.toml", tarfile.REGTYPE, b"x", ""),
            ("vendor/pi-agent/package.json", tarfile.REGTYPE, b"{}", ""),
        ],
    )
    assert "vendor/pi-agent/package.json" in [entry.name for entry in entries(ok)]
    other = tar_of(
        tmp_path / "other.tar.gz",
        [
            ("brand.toml", tarfile.REGTYPE, b"x", ""),
            ("vendor/other/x.ts", tarfile.REGTYPE, b"x", ""),
        ],
    )
    with pytest.raises(Refused) as caught:
        entries(other)
    assert caught.value.code == "ERR_OUTSIDE"


def test_the_workspace_map_is_a_root_file_of_the_archive(tmp_path: Path) -> None:
    archive = tar_of(
        tmp_path / "map.tar.gz",
        [
            ("brand.toml", tarfile.REGTYPE, b"x", ""),
            ("workspaces.json", tarfile.REGTYPE, b"{}", ""),
        ],
    )
    assert "workspaces.json" in [entry.name for entry in entries(archive)]
