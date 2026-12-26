"""The release build: archive, checksums, and everything beside it (plan §16.6, card M8.1)."""

from __future__ import annotations

import gzip
import io
import tarfile
from pathlib import Path

from archive import sha256_of
from contents import Member


def write_archive(members: list[Member], out: Path, epoch: int) -> str:
    """A tar.gz whose bytes depend only on the members: sorted names, fixed times and owners."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for member in sorted(members, key=lambda item: item.arcname):
            data = member.bytes()
            info = tarfile.TarInfo(member.arcname)
            info.size = len(data)
            info.mtime = epoch
            info.mode = 0o755 if member.executable else 0o644
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            tar.addfile(info, io.BytesIO(data))
    temporary = out.with_name(out.name + ".partial")
    with (
        temporary.open("wb") as handle,
        gzip.GzipFile(filename="", mode="wb", fileobj=handle, mtime=0) as packed,
    ):
        packed.write(raw.getvalue())
    temporary.replace(out)
    return sha256_of(out)
