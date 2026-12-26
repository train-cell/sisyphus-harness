"""Checks before anything is unpacked: sums, paths, links, duplicates (plan §16.6, card M8.1)."""

from __future__ import annotations

import io
import tarfile
from pathlib import Path

import pytest
from archive import Refused, check_sum, entries, extract, read_member, read_sums

GREEK_DIR = "packages/cli/src/ελληνικά φάκελος/αρχείο.ts"


def tar_of(path: Path, items: list[tuple[str, int, bytes, str]]) -> Path:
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
    with pytest.raises(Refused) as caught:
        check_sum(archive, sums)
    assert caught.value.code == "ERR_SUM"


def test_the_right_sum_passes_and_is_read_back(tmp_path: Path) -> None:
    import hashlib

    archive = tar_of(tmp_path / "a.tar.gz", [("brand.toml", tarfile.REGTYPE, b"x", "")])
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    sums = sums_of(archive, digest)
    assert check_sum(archive, sums) == digest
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
    tmp_path: Path, name: str, kind: int, link: str, code: str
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
