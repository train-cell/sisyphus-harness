"""Says in words that a newer Python is needed. Whoever starts one of the two commands with the
Python of the Mac itself would read an error of Python otherwise. This file is loaded before the
others, and every old Python can read it."""

import sys

if sys.version_info < (3, 12):  # noqa: UP036 - that is the question here
    sys.stderr.write(
        "ERR_PYTHON: this needs Python 3.12 or a newer one, and this is Python "
        f"{sys.version_info[0]}.{sys.version_info[1]}. Nothing was changed. "
        "Install Python 3.12 and start the same command with python3.12\n"
    )
    raise SystemExit(2)
