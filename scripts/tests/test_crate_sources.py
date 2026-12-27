"""What a build takes from the network is what the lock files name, also a week after it came."""

import hashlib
import io
import tarfile
from collections.abc import Callable
from pathlib import Path

import licenses
import pytest
from harness_dev.crate_sources import changed_crates
from tests.conftest import REPO

# The last two are one file on a Mac. A crate that the desktop app needs has them.
FILES = {
    "Cargo.toml": b"[package]\n",
    "src/lib.rs": b"pub fn right() {}\n",
    "README.md": b"read\n",
    "Readme.md": b"read\n",
}


def packed(files: dict[str, bytes]) -> bytes:
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as archive:
        for name, text in files.items():
            one = tarfile.TarInfo(f"wide-1.0.0/{name}")
            one.size = len(text)
            archive.addfile(one, io.BytesIO(text))
    return out.getvalue()


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """An app whose lock file names one crate, and that crate where cargo keeps it."""
    archive, home = packed(FILES), tmp_path / "home"
    package = (
        'name = "wide"\nversion = "1.0.0"\n'
        'source = "registry+https://github.com/rust-lang/crates.io-index"\n'
        f'checksum = "{hashlib.sha256(archive).hexdigest()}"\n'
    )
    crate = home / "registry/src/index.crates.io-0/wide-1.0.0"
    for path, text in (
        (tmp_path / "Cargo.toml", b"[workspace]\n"),
        (tmp_path / "Cargo.lock", b"version = 4\n"),
        (tmp_path / "apps/window/Cargo.toml", b"[workspace]\n"),
        (tmp_path / "apps/window/Cargo.lock", f"[[package]]\n{package}".encode()),
        (home / "registry/cache/index.crates.io-0/wide-1.0.0.crate", archive),
        (crate / ".cargo-ok", b'{"v":1}'),
        *((crate / name, text) for name, text in FILES.items()),
    ):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text)
    monkeypatch.setenv("CARGO_HOME", str(home))
    return home


CRATE = "registry/src/index.crates.io-0/wide-1.0.0"
ARCHIVE = "registry/cache/index.crates.io-0/wide-1.0.0.crate"


def test_a_crate_is_the_one_that_the_lock_file_names(tmp_path: Path, home: Path) -> None:
    assert changed_crates(tmp_path) == []
    # Cargo unpacks it at the first build.
    (home / CRATE).rename(home / "elsewhere")
    assert changed_crates(tmp_path) == []


@pytest.mark.parametrize(
    ("change", "told"),
    [
        (lambda home: (home / CRATE / "src/lib.rs").write_bytes(b"evil"), "src/lib.rs"),
        (lambda home: (home / CRATE / "src/lib.rs").unlink(), "src/lib.rs"),
        # Cargo runs it when the manifest says nothing about it.
        (lambda home: (home / CRATE / "build.rs").write_bytes(b"evil"), "build.rs"),
        (lambda home: (home / CRATE / "build.rs").symlink_to("/nowhere"), "build.rs"),
        (lambda home: (home / ARCHIVE).write_bytes(packed(FILES | {"b": b""})), "its archive"),
        (lambda home: (home / ARCHIVE).unlink(), "its archive"),
    ],
)
def test_a_crate_that_somebody_has_changed_is_told(
    tmp_path: Path, home: Path, change: Callable[[Path], object], told: str
) -> None:
    """A test has all rights, and cargo compares a crate only when it comes."""
    change(home)
    line = f"wide-1.0.0 is not the crate that apps/window/Cargo.lock names: {told}"
    assert changed_crates(tmp_path) == [line]


@pytest.mark.parametrize("name", ["config.toml", "config"])
def test_a_setting_of_cargo_that_is_in_no_commit_is_told(
    tmp_path: Path, home: Path, name: str
) -> None:
    """It can name another compiler, for every build of every work folder."""
    (home / name).write_text("[build]\n", encoding="utf-8")
    assert changed_crates(tmp_path) == [f"cargo takes settings from {home / name}"]


def test_a_crate_that_somebody_has_changed_makes_the_step_of_the_licenses_red(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # stands in: a changed crate. The real folder belongs to all work folders of this computer.
    monkeypatch.setattr(licenses, "changed_crates", lambda root: [f"{root.name}: changed"])
    assert licenses.main(["--root", str(REPO), "--only", "packages"]) == 1
    assert capsys.readouterr().out == f"{REPO.name}: changed\n"
