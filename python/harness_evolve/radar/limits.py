"""The limits of the reader and of the parsers (plan §10.2: size, time and count).

A body above the size limit is refused. More items than the count limit are cut, and the cut is
counted. The deadline stops a read that is too slow.
"""

from __future__ import annotations

from typing import Final

# The largest feed of the list had 1.76 MB on 2026-12-24, and it grows with every release.
MAX_BODY_BYTES: Final = 8 * 1024 * 1024
# The newest entries stand first in every feed of the list.
MAX_ITEMS: Final = 200
# So many cards come out of one feed at most: a person has to be able to read them.
MAX_CARDS: Final = 5
# So much of the text of one item is read. A card shows far less.
MAX_TEXT_CHARS: Final = 20_000
MAX_TITLE_CHARS: Final = 120
MAX_SUMMARY_CHARS: Final = 600
MAX_VERSION_CHARS: Final = 40
MAX_DEPTH: Final = 100
MAX_REDIRECTS: Final = 2
# For one feed, with all its redirects.
READ_DEADLINE_S: Final = 30.0
