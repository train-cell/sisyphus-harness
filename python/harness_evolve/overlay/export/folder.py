"""Looks through a folder that the person wants to give away, for everything private, before it gets
its name (plan §12 "Bundles", §16.5). It is the scan of the export of changes, with the same words
of the person and the same list of what they let out. It changes nothing and sends nothing.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import asdict
from pathlib import Path
from tempfile import TemporaryDirectory

from harness_evolve.observe.record import Json
from harness_evolve.overlay.commits import history
from harness_evolve.overlay.export.leave import policy_of, reader_for, refuse
from harness_evolve.overlay.export.look import Found, Reader
from harness_evolve.overlay.export.person import at_home
from harness_evolve.overlay.overlay import Overlay
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import quiet


def looked_through(overlay: Overlay, folder: Path) -> Json:
    """What the person lets out of it. Anything else that is found is a refusal."""
    if not folder.is_dir():
        raise Refused("ERR_NOT_FOUND_PLACE", at_home(folder))
    # Names that the release has too are public. Without an overlay the checkout is the release.
    checkout, base, tip = overlay.checkout, overlay.base(), overlay.tip()
    own = [] if base is None or tip is None else history(checkout, base, tip)
    release = base or "HEAD"
    with TemporaryDirectory() as held_in:
        policy = policy_of(quiet(checkout), release, Path(held_in))
    # A name in a commit that only the person has is known to nobody else.
    is_public = overlay.is_public(release, own)
    reader = reader_for(overlay, policy, release, own, is_public=is_public)
    found = list(dict.fromkeys(_found(reader, folder)))
    refuse(found, overlay)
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
        elif place.is_dir():
            # Of a folder with files each of them says the name.
            if not any(place.iterdir()):
                yield from reader.name(path)
        else:
            yield from reader.name(path)
            yield from reader.file(path, place.read_bytes())
