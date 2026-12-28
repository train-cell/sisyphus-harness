"""Looks through a folder that the person wants to give away, for everything private, before it gets
its name (plan §12 "Bundles", §16.5). It is the scan of the export of changes, with the same words
of the person and the same list of what they let out. It changes nothing and sends nothing.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import asdict
from pathlib import Path

from scan_private import Policy

from harness_evolve.observe.record import Json
from harness_evolve.overlay.export.leave import RULES, reader_for, refuse
from harness_evolve.overlay.export.look import Found, Reader
from harness_evolve.overlay.export.person import at_home
from harness_evolve.overlay.overlay import Overlay
from harness_evolve.overlay.project import ROOT
from harness_evolve.overlay.refusals import Refused


def looked_through(overlay: Overlay, folder: Path) -> Json:
    """What the person lets out of it. Anything else that is found is a refusal."""
    if not folder.is_dir():
        raise Refused("ERR_NOT_FOUND_PLACE", at_home(folder))
    # Names that the release has too are public. Without an overlay the checkout is the release.
    reader = reader_for(overlay, Policy.load(ROOT / RULES), overlay.base() or "HEAD", ())
    found = list(dict.fromkeys(_found(reader, folder)))
    refuse(found, overlay.app_home)
    return {
        "allowed": [asdict(one) for one in sorted(found)],
        "pictures": sorted(set(reader.pictures)),
        "known": reader.person.known,
        "notes": overlay.notes.all,
    }


def _found(reader: Reader, folder: Path) -> Iterator[Found]:
    for place in sorted(folder.rglob("*")):
        path = str(place.relative_to(folder))
        if place.is_symlink():
            yield from reader.name(path)
            yield from reader.link(path, str(place.readlink()))
        elif not place.is_dir():
            yield from reader.name(path)
            yield from reader.file(path, place.read_bytes())
