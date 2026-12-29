"""Whether the page of a new clone opens, for whoever has typed what the README says (R12).

The commands of the text run in the walk. This one serves until somebody stops it, so it has a look
of its own at the end: the address that the program names, the page behind it, and each program and
style that this page asks for.
"""

from __future__ import annotations

import json
import re
import subprocess
import threading
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urljoin

from doc_check.home import clean_environment, end_group
from doc_check.model import Problem
from doc_check.wall import walled

WORDS = ("web", "--port", "0", "--json", "--stop-when-stdin-closes")
PATIENCE = 60.0
NEEDED = re.compile(r'<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"')


def page_problems(path: str, clone: Path, home: Path) -> list[Problem]:
    """Starts the page of the clone, looks at it, and ends it again."""
    program = ["node", str(clone / "packages" / "cli" / "src" / "bin.ts"), *WORDS]
    process = subprocess.Popen(
        walled(program, home, [clone]),
        cwd=clone,
        env=clean_environment(home),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=True,
    )
    assert process.stdin is not None and process.stdout is not None and process.stderr is not None
    # A program that says nothing is ended, and then the line below is empty.
    clock = threading.Timer(PATIENCE, end_group, [process.pid])
    clock.start()
    try:
        first = process.stdout.readline().decode("utf-8", "replace")
        said = json.loads(first) if first.startswith("{") else {}
        if "url" not in said:
            end_group(process.pid)
            why = process.stderr.read().decode("utf-8", "replace").strip()
            return [Problem(path, 0, f"`{' '.join(WORDS)}` opens no page: {why or first}")]
        return [Problem(path, 0, words) for words in _look(str(said["url"]))]
    finally:
        clock.cancel()
        process.stdin.close()
        try:
            process.wait(10)
        except subprocess.TimeoutExpired:
            end_group(process.pid)
        for pipe in (process.stdout, process.stderr):
            pipe.close()


def _look(url: str) -> list[str]:
    kind, page = _read(url)
    if not kind.startswith("text/html"):
        return [f"{url} is no page: {kind}"]
    needed = NEEDED.findall(page)
    if not any(name.endswith(".js") for name in needed):
        return [f"the page at {url} asks for no program"]
    answers = {name: _read(urljoin(url, name))[0] for name in needed}
    return [f"{name} of the page: {kind}" for name, kind in answers.items() if "/" not in kind]


def _read(url: str) -> tuple[str, str]:
    """What kind of answer it is, and the answer. Of one that did not come, the reason."""
    try:
        # The address is one of this computer: the program has just named it.
        with urllib.request.urlopen(url, timeout=PATIENCE) as answer:
            return answer.headers.get_content_type(), answer.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        return f"answer {error.code}", ""
    except OSError as error:
        return f"no answer ({error})", ""
