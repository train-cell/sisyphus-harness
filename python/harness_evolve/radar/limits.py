"""The limits of the reader and of the parsers (plan §10.2: size, time and count).

A body above the size limit is refused. More items than the count limit are cut, and the cut is
counted. The deadline stops a read that is too slow.
"""

from __future__ import annotations

from typing import Final

MAX_BODY_BYTES: Final = 2 * 1024 * 1024
MAX_ITEMS: Final = 200
MAX_TITLE_CHARS: Final = 120
MAX_SUMMARY_CHARS: Final = 600
MAX_VERSION_CHARS: Final = 40
MAX_REDIRECTS: Final = 2
READ_DEADLINE_S: Final = 10.0
