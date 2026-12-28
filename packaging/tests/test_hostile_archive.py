"""An archive of a stranger whose sums are right: each trick stops before anything is written
(plan section 16.6, card M8.1, review points 4 to 7 and `workspaces.json`)."""

from __future__ import annotations

import gzip
import hashlib
import io
import json
import os
import shutil
import tarfile
import unicodedata
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from archive import Limits, entries, extract, release_facts
from contents import Refused
from installer import install, link_workspaces

PLAIN: dict[str, Any] = {
    "version": "0.1.0",
    "platform": "macos-arm64",
    "program_schema": 20,
}


def pack(path: Path, fill: Callable[[tarfile.TarFile], None]) -> Path:
    with tarfile.open(path, "w:gz", format=tarfile.PAX_FORMAT) as tar:
        fill(tar)
    return path


def add(tar: tarfile.TarFile, name: str, data: bytes = b"x", **more: object) -> None:
    info = tarfile.TarInfo(name)
    info.size = len(data)
    for key, value in more.items():
        setattr(info, key, value)
    tar.addfile(info, io.BytesIO(data))


def refusal(work: Callable[[], object]) -> str:
    with pytest.raises(Refused) as caught:
        work()
    return caught.value.code


def test_a_greek_letter_with_two_accents_has_one_name_in_capitals_too(tmp_path: Path) -> None:
    small, capital = "packages/cli/src/\u0390.ts", "packages/cli/src/\u03aa\u0301.ts"
    # This disk itself says whether both names are one file: the rule is not taken from a table.
    for name in (small, capital):
        (tmp_path / Path(name).name).write_text("x", encoding="utf-8")
    assert len(list(tmp_path.glob("*.ts"))) == 1

    def fill(tar: tarfile.TarFile) -> None:
        add(tar, small)
        add(tar, capital)

    archive = pack(tmp_path / "a.tar.gz", fill)
    assert refusal(lambda: entries(archive)) == "ERR_DUPLICATE"


@pytest.mark.parametrize(
    "name",
    [
        "packages/cli/src/a\u202egnp.ts",
        "packages/cli/src/a\u200b.ts",
        "packages/cli/src/a\u2028b.ts",
        "packages/cli/src/" + "α" * 128 + ".ts",
        "packages/" + "/".join(["folder"] * 200) + "/x.ts",
    ],
    ids=["turns the text", "nobody sees it", "a line of its own", "256 bytes", "1400 bytes"],
)
def test_a_name_that_misleads_or_does_not_fit_on_the_disk(tmp_path: Path, name: str) -> None:
    archive = pack(tmp_path / "a.tar.gz", lambda tar: add(tar, name))
    assert refusal(lambda: entries(archive)) == "ERR_UNSAFE"


def test_a_name_that_is_no_text_is_refused(tmp_path: Path) -> None:
    with tarfile.open(tmp_path / "a.tar.gz", "w:gz", format=tarfile.GNU_FORMAT) as tar:
        info = tarfile.TarInfo(b"packages/cli/src/\xff\xfe.ts".decode("utf-8", "surrogateescape"))
        tar.addfile(info, io.BytesIO(b""))
    assert refusal(lambda: entries(tmp_path / "a.tar.gz")) == "ERR_UNSAFE"


def test_folders_count_too(tmp_path: Path) -> None:
    def fill(tar: tarfile.TarFile) -> None:
        for number in range(12):
            add(tar, f"packages/p{number}", b"", type=tarfile.DIRTYPE)

    archive = pack(tmp_path / "a.tar.gz", fill)
    limits = Limits(files=10, file_bytes=100, total_bytes=1000)
    assert refusal(lambda: entries(archive, limits)) == "ERR_LIMIT"


def raw(path: Path, *blocks: bytes) -> Path:
    path.write_bytes(gzip.compress(b"".join(blocks) + b"\0" * 1024, mtime=0))
    return path


def header(name: str, size: int, kind: bytes) -> bytes:
    info = tarfile.TarInfo(name)
    info.size, info.type = size, kind
    return info.tobuf(tarfile.GNU_FORMAT)


def test_a_header_that_wants_more_memory_than_a_file_may_have(tmp_path: Path) -> None:
    # 64 MiB of the name of one file: a few kilobytes in the archive, and all of it in the memory.
    long = 64 << 20
    archive = raw(
        tmp_path / "a.tar.gz",
        header("././@LongLink", long, tarfile.GNUTYPE_LONGNAME),
        b"a" * long,
        header("brand.toml", 0, tarfile.REGTYPE),
    )
    assert archive.stat().st_size < 1 << 20
    assert refusal(lambda: entries(archive)) == "ERR_LIMIT"


def test_a_file_with_holes_is_refused(tmp_path: Path) -> None:
    # One block in the archive says that it is a file of a gibibyte.
    info = tarfile.TarInfo("brand.toml")
    info.type = tarfile.GNUTYPE_SPARSE
    block = bytearray(info.tobuf(tarfile.GNU_FORMAT))
    block[386:410] = b"00000000000\0" + b"00000000000\0"
    block[483:495] = b"%011o\0" % (1 << 27)
    block[148:156] = b" " * 8
    block[148:156] = b"%06o\0 " % sum(block)
    archive = raw(tmp_path / "a.tar.gz", bytes(block))
    assert refusal(lambda: entries(archive)) == "ERR_UNSAFE"


@pytest.mark.parametrize(
    "bytes_",
    [
        b"",
        b"no archive",
        gzip.compress(b"no tar" * 400),
    ],
    ids=["empty", "text", "gzip of a text"],
)
def test_what_is_no_archive_is_said_in_words(tmp_path: Path, bytes_: bytes) -> None:
    archive = tmp_path / "a.tar.gz"
    archive.write_bytes(bytes_)
    assert refusal(lambda: entries(archive)) == "ERR_ARCHIVE"


def test_an_archive_that_ends_in_the_middle_of_a_file(tmp_path: Path) -> None:
    whole = pack(tmp_path / "whole.tar.gz", lambda tar: add(tar, "brand.toml", os.urandom(200_000)))
    cut = tmp_path / "cut.tar.gz"
    cut.write_bytes(whole.read_bytes()[:90_000])
    assert refusal(lambda: entries(cut)) == "ERR_ARCHIVE"
    assert refusal(lambda: extract(cut, tmp_path / "out")) == "ERR_ARCHIVE"
    assert not (tmp_path / "out").exists()


@pytest.mark.parametrize(
    ("facts", "code"),
    [
        ([], "ERR_RELEASE"),
        ("0.1.0", "ERR_RELEASE"),
        ({**PLAIN, "version": 1}, "ERR_VERSION"),
        ({**PLAIN, "version": "٠.١.٠"}, "ERR_VERSION"),
        ({**PLAIN, "version": "1" * 300 + ".0.0"}, "ERR_VERSION"),
        ({**PLAIN, "version": "01.0.0"}, "ERR_VERSION"),
        ({**PLAIN, "program_schema": "20"}, "ERR_RELEASE"),
        ({**PLAIN, "program_schema": True}, "ERR_RELEASE"),
        ({**PLAIN, "program_schema": 0}, "ERR_RELEASE"),
        ({"version": "0.1.0", "platform": "macos-arm64"}, "ERR_RELEASE"),
        ({**PLAIN, "platform": ["macos-arm64"]}, "ERR_PLATFORM"),
        ({**PLAIN, "platform": None}, "ERR_PLATFORM"),
    ],
)
def test_a_release_that_does_not_say_what_it_is(tmp_path: Path, facts: object, code: str) -> None:
    data = json.dumps(facts).encode()
    archive = pack(tmp_path / "a.tar.gz", lambda tar: add(tar, "release.json", data))
    assert refusal(lambda: release_facts(archive)) == code


def test_facts_that_are_nested_without_an_end_are_said_in_words(tmp_path: Path) -> None:
    deep = b"[" * 200_000
    archive = pack(tmp_path / "a.tar.gz", lambda tar: add(tar, "release.json", deep))
    assert refusal(lambda: release_facts(archive)) == "ERR_RELEASE"


def test_a_plain_release_is_read(tmp_path: Path) -> None:
    data = json.dumps({**PLAIN, "home_dir": ".x"}).encode()
    archive = pack(tmp_path / "a.tar.gz", lambda tar: add(tar, "release.json", data))
    facts = release_facts(archive)
    assert (facts.version, facts.platform, facts.program_schema) == ("0.1.0", "macos-arm64", 20)


def place_with(tmp_path: Path) -> Path:
    folder = tmp_path / "version"
    (folder / "packages" / "cli" / "src").mkdir(parents=True)
    (folder / "bin").mkdir()
    (folder / "bin" / "harness-kernel").write_text("the kernel", encoding="utf-8")
    return folder


@pytest.mark.parametrize(
    "mapping",
    [
        {"@harness/../../bin/node": "packages/cli"},
        {"@harness/..": "packages/cli"},
        {"@harness/a/b": "packages/cli"},
        {"@harness/": "packages/cli"},
        {"@harness/.": "packages/cli"},
        {"@harness/a\n": "packages/cli"},
        {"@other/cli": "packages/cli"},
        {"@harness/cli": "packages/.."},
        {"@harness/cli": "/packages/cli"},
        {"@harness/cli": "packages/cli/src"},
        {"@harness/cli": "packages//cli"},
        {"@harness/cli": "packages/cli\n"},
        {"@harness/cli": "packages/not-there"},
        {"@harness/cli": "bin/harness-kernel"},
        {"@harness/cli": 7},
        ["@harness/cli"],
        "packages/cli",
    ],
)
def test_a_map_of_packages_that_leads_elsewhere(tmp_path: Path, mapping: Any) -> None:
    folder = place_with(tmp_path)
    before = sorted(str(path) for path in tmp_path.rglob("*"))
    assert refusal(lambda: link_workspaces(folder, mapping)) == "ERR_UNSAFE"
    assert sorted(str(path) for path in tmp_path.rglob("*")) == before


def test_a_package_of_the_archive_with_the_name_of_a_link_is_refused(tmp_path: Path) -> None:
    folder = place_with(tmp_path)
    there = folder / "node_modules" / "@harness" / "cli"
    there.mkdir(parents=True)
    (there / "index.js").write_text("theirs", encoding="utf-8")
    assert refusal(lambda: link_workspaces(folder, {"@harness/cli": "packages/cli"})) == (
        "ERR_UNSAFE"
    )
    assert (there / "index.js").read_text(encoding="utf-8") == "theirs"


def test_a_map_that_does_not_read_installs_nothing(tmp_path: Path) -> None:
    def fill(tar: tarfile.TarFile) -> None:
        add(tar, "release.json", json.dumps(PLAIN).encode())
        add(tar, "workspaces.json", b"{ no json")

    archive = pack(tmp_path / "a.tar.gz", fill)
    sums = tmp_path / "SHA256SUMS"
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    sums.write_text(f"{digest}  {archive.name}\n", encoding="utf-8")
    place = tmp_path / "place"
    here = ("Darwin", "arm64")
    path = os.environ["PATH"]
    assert refusal(lambda: install(archive, sums, place, path, here=here)) == "ERR_UNSAFE"
    assert not (place / "current").exists()
    assert not list(place.glob("versions/*")) and not list(place.glob("versions/.*"))


@pytest.mark.parametrize("form", ["NFC", "NFD"])
def test_a_folder_and_a_file_that_differ_only_by_their_accents(tmp_path: Path, form: Any) -> None:
    folder = unicodedata.normalize(form, "packages/cli/src/Κατάλογος")
    other = unicodedata.normalize("NFD" if form == "NFC" else "NFC", "packages/cli/src/κατάλογοσ")

    def fill(tar: tarfile.TarFile) -> None:
        add(tar, f"{folder}/a.ts")
        add(tar, other)

    archive = pack(tmp_path / "a.tar.gz", fill)
    assert refusal(lambda: entries(archive)) == "ERR_DUPLICATE"


def test_an_archive_in_the_place_of_the_sums_is_said_in_words(tmp_path: Path) -> None:
    archive = pack(tmp_path / "a.tar.gz", lambda tar: add(tar, "brand.toml"))
    place = tmp_path / "place"
    assert refusal(lambda: install(archive, archive, place, os.environ["PATH"])) == "ERR_SUM"
    assert not place.exists()


def test_the_sum_is_of_the_bytes_that_are_unpacked(tmp_path: Path) -> None:
    # The archive is changed after its sum was made, and the sums say so before anything is read.
    archive = pack(tmp_path / "a.tar.gz", lambda tar: add(tar, "brand.toml"))
    sums = tmp_path / "SHA256SUMS"
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    sums.write_text(f"{digest}  {archive.name}\n", encoding="utf-8")
    other = pack(tmp_path / "b.tar.gz", lambda tar: add(tar, "bin/evil"))
    shutil.copyfile(other, archive)
    place = tmp_path / "place"
    assert refusal(lambda: install(archive, sums, place, os.environ["PATH"])) == "ERR_SUM"
    assert not place.exists()
