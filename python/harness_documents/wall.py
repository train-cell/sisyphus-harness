"""What stands around the reader of a document. The bytes come in at one end and text goes out at
the other. Closed are the network, every file but those of Python and of the system, writing, all
other programs and what is known of them, and the services of the system, by which a program would
reach the clipboard, the keychain or an open window. Without such a wall no document is opened."""

from __future__ import annotations

import shutil
import sys
from collections.abc import Iterable
from pathlib import Path
from typing import Final

from harness_documents.errors import DocumentFailure

SANDBOX_EXEC: Final = Path("/usr/bin/sandbox-exec")
BWRAP_IN: Final = "/usr/bin:/bin:/usr/local/bin"
# Where the libraries lie that a Python loads: those of the system, and those of the usual ways to
# install one. The kernel has the same list for its own sandbox (`harness-trust`), and a longer one.
_LIBRARIES_OF_A_MAC: Final = (
    "/usr/lib",
    "/usr/share",
    "/System/Library",
    "/System/Cryptexes",
    "/System/Volumes/Preboot/Cryptexes",
    "/Library/Apple",
    "/private/var/db/dyld",
    "/private/var/db/timezone",
    "/opt/homebrew/Cellar",
    "/opt/homebrew/lib",
    "/opt/homebrew/opt",
    "/opt/local/lib",
    "/opt/local/libexec",
    "/usr/local/Cellar",
    "/usr/local/lib",
    "/usr/local/opt",
    "/nix/store",
)
_LIBRARIES_OF_LINUX: Final = (
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib32",
    "/lib64",
    "/nix/store",
    "/etc/alternatives",
    "/etc/ld.so.cache",
    "/etc/ld.so.conf",
    "/etc/ld.so.conf.d",
    "/etc/localtime",
)
# As many as a system follows before it gives up.
MOST_LINKS: Final = 32
_KERNEL_VALUES: Final = ("hw.", "kern.", "machdep.", "vm.", "sysctl.", "security.mac.")


def own_places() -> tuple[Path, ...]:
    """Where this program and its Python stand. They may lie in the home of the person."""
    # Python looks into the folder above to find a part by its name.
    code = Path(__file__).resolve().parents[1]
    return tuple(sorted({Path(sys.prefix).resolve(), Path(sys.base_prefix).resolve(), code}))


def links_to(program: Path) -> tuple[Path, ...]:
    """Each link on the way from the name by which this Python was started to the program itself. A
    Mac starts no program through a link that the wall hides, and a link can lie anywhere: an
    installed harness has one to `/opt/homebrew/bin/python3.12`, which is another one."""
    here, still, links = Path("/"), list(program.absolute().parts[1:]), list[Path]()
    while still and len(links) < MOST_LINKS:
        name = still.pop(0)
        if name == "..":
            here = here.parent
        elif (step := here / name).is_symlink():
            links.append(step)
            leads = step.readlink()
            still = [*(leads.parts[1:] if leads.is_absolute() else leads.parts), *still]
            here = Path("/") if leads.is_absolute() else here
        else:
            here = step
    return tuple(links)


def wall(home: Path) -> tuple[str, ...]:
    """The words before the command."""
    own = own_places()
    if any(home.is_relative_to(place) for place in own):
        why = "its Python stands in your home folder itself, so the wall would leave that open"
        raise DocumentFailure("ERR_DOCUMENT_NO_WALL", why)
    if sys.platform == "darwin":
        return of_a_mac(SANDBOX_EXEC, own, links_to(Path(sys.executable)))
    return of_linux(shutil.which("bwrap", path=BWRAP_IN), own)


def of_a_mac(program: Path, own: Iterable[Path], links: Iterable[Path] = ()) -> tuple[str, ...]:
    if not program.is_file():
        raise _missing()
    # A path can have any sign in it, so none stands in the profile itself.
    names = {f"OWN{number}": place for number, place in enumerate(own)}
    ways = {folder for place in [*names.values(), *links] for folder in [place, *place.parents]}
    above = {f"WAY{number}": folder for number, folder in enumerate(sorted(ways))}
    opened = "".join(f' (subpath (param "{name}"))' for name in names)
    system = "".join(f' (subpath "{place}")' for place in _LIBRARIES_OF_A_MAC)
    values = "".join(f' (sysctl-name-prefix "{name}")' for name in _KERNEL_VALUES)
    profile = (
        "(version 1)(deny default)"
        # On a Mac a Python of a framework begins with a small program that starts the real one.
        f"(allow process-exec*{opened})"
        # The first line does not close this one: without a line of its own, a Mac gives out the
        # arguments and the variables of every program of the person.
        "(deny process-info*)"
        f"(allow sysctl-read{values})"
        '(deny sysctl-read (sysctl-name-prefix "kern.proc"))'
        f"(allow file-read*{system}{opened})"
        '(allow file-read* (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))'
        # No program starts on a Mac that cannot see which folders lie at the top of the disk.
        '(allow file-read* (literal "/"))'
        # Of a folder on the way only that it is there, and no names in it. Of a link its goal.
        f"(allow file-read-metadata{''.join(f' (literal (param "{name}"))' for name in above)})"
    )
    given = [f"-D{name}={place}" for name, place in {**names, **above}.items()]
    return (str(program), *given, "-p", profile)


def of_linux(bwrap: str | None, own: Iterable[Path]) -> tuple[str, ...]:
    """Nothing is there but what is bound. No `/proc`, by which one reaches the files of the other
    programs of this person, and no `/run`, where services listen."""
    if bwrap is None:
        raise _missing()
    system = [word for place in _LIBRARIES_OF_LINUX for word in ("--ro-bind-try", place, place)]
    seen = [word for place in own for word in ("--ro-bind", str(place), str(place))]
    return (
        *(bwrap, "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL"),
        *(*system, *seen, "--dev", "/dev", "--remount-ro", "/", "--chdir", "/", "--"),
    )


def _missing() -> DocumentFailure:
    return DocumentFailure(
        "ERR_DOCUMENT_NO_WALL",
        "a document is only opened behind a sandbox, and sandbox-exec or bwrap is not here",
    )
