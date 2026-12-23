"""What can keep an owner from using or removing his own file: missing rights, the marks of macOS
(`chflags uchg`), and its access lists (`chmod +a`).

An entry of an access list counts more than the rights, also against the owner. No module of Python
knows these lists, so the functions of the system are called here. Linux has no list that can shut
out the owner, and there a mark needs the rights of the administrator.

Nothing here follows a link: what a link of an arm points to may belong to the user.
"""

from __future__ import annotations

import ctypes
import errno
import os
import stat
import struct
import sys
from functools import cache
from pathlib import Path

IMMUTABLE = stat.UF_IMMUTABLE | stat.UF_APPEND
# A list that does not even let its owner read it.
UNREADABLE = "a list that denies to read it"
# <sys/acl.h> of macOS: the only kind of list that it has.
_EXTENDED = 0x100
# <sys/attr.h> and <sys/kauth.h>: set one attribute, the access list, of the thing itself and not
# of what it points to. The value says that there is no list.
_WHICH = struct.pack("=HHIIIII", 5, 0, 0x00400000, 0, 0, 0, 0)
_NOTHING = struct.pack("=I16s16sII", 0x012CC16D, b"", b"", 0xFFFFFFFF, 0)
_VALUE = struct.pack("=iI", 8, len(_NOTHING)) + _NOTHING
_NO_FOLLOW = 1


@cache
def _system() -> ctypes.CDLL:
    system = ctypes.CDLL(None, use_errno=True)
    pointer, number, text = ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p
    for name, gives, takes in (
        ("acl_get_link_np", pointer, (text, number)),
        ("acl_set_link_np", number, (text, number, pointer)),
        ("acl_to_text", pointer, (pointer, pointer)),
        ("acl_from_text", pointer, (text,)),
        ("acl_free", number, (pointer,)),
        ("setattrlist", number, (text, text, text, ctypes.c_size_t, ctypes.c_uint)),
    ):
        function = getattr(system, name)
        function.restype, function.argtypes = gives, takes
    return system


def access_list(path: Path) -> str | None:
    """The access list as text, or None when there is none."""
    if sys.platform != "darwin":
        return None
    system = _system()
    found = system.acl_get_link_np(os.fsencode(path), _EXTENDED)
    if not found:
        return UNREADABLE if ctypes.get_errno() in (errno.EACCES, errno.EPERM) else None
    text = system.acl_to_text(found, None)
    try:
        return ctypes.string_at(text).decode("utf-8", "replace")
    finally:
        system.acl_free(text)
        system.acl_free(found)


def give_access_list(path: Path, text: str) -> None:
    """Put a list back that `access_list` gave."""
    system = _system()
    made = system.acl_from_text(text.encode("utf-8"))
    done = system.acl_set_link_np(os.fsencode(path), _EXTENDED, made)
    number = ctypes.get_errno()
    system.acl_free(made)
    if done != 0:
        raise OSError(number, os.strerror(number), str(path))


def _drop_access_list(path: str) -> None:
    """Take the list away, also when it denies that. An error shows at the next step on the file."""
    _system().setattrlist(os.fsencode(path), _WHICH, _VALUE, len(_VALUE), _NO_FOLLOW)


def stands(path: Path) -> bool:
    """Whether something is there, also when nobody may look at it. `os.path.lexists` says no to
    a file that denies the look."""
    try:
        path.lstat()
    except (FileNotFoundError, NotADirectoryError):
        return False
    except PermissionError:
        return True
    return True


def unlock(path: str) -> os.stat_result:
    """Take away what keeps the owner from it. Returns what stands there."""
    if sys.platform == "darwin":
        _drop_access_list(path)
        if _is_marked(path):
            # A marked file keeps its list, and a list can deny the look at the marks.
            os.chflags(path, 0, follow_symlinks=False)
            _drop_access_list(path)
    info = os.lstat(path)
    if stat.S_ISDIR(info.st_mode) and info.st_mode & 0o700 != 0o700:
        Path(path).chmod(0o700)
    return info


def _is_marked(path: str) -> bool:
    if sys.platform != "darwin":
        return False
    try:
        return bool(os.lstat(path).st_flags & IMMUTABLE)
    except PermissionError:
        return True
