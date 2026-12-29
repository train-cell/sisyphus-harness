"""A removal of the data takes what the program makes in its home, and knows it by its name
(`[home]` in manifest.toml, card M8.1). The names are compared with the ones in the code, so that a
new part cannot leave its folder behind and call it one of the person."""

from __future__ import annotations

import json
import re
import shutil
import subprocess

from contents import ROOT, manifest
from home import PROGRAM

ASKS = """
import { STORAGE_ROWS } from "./packages/cli/src/work/storage.ts";
import { OWN } from "./packages/importers/src/home.ts";
const top = (path) => path.split("/")[0];
console.log(JSON.stringify({
  storage: STORAGE_ROWS.map(({ path }) => top(path)),
  own: Object.values(OWN).map(top),
}));
"""
# How the code of each language names something at the top of the home.
IN_TYPESCRIPT = re.compile(r'\b(?:join|resolve)\(\s*(?:\w+\.)*appHome,\s*"([^"/]+)')
IN_PYTHON = re.compile(r'\b_?app_home\s*/\s*"([^"/]+)')


def test_the_removal_knows_what_the_page_of_the_files_names() -> None:
    node = shutil.which("node")
    assert node is not None
    done = subprocess.run(
        [node, "--input-type=module", "-e", ASKS],
        capture_output=True,
        text=True,
        cwd=ROOT,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    # What a person writes there, or lets `import home` copy there. It is theirs, and it stays.
    persons = set(said["own"]) - {"config"}
    assert persons == {"instructions", "skills", "commands", "profiles"}
    ours = set(manifest()["home"]["names"])
    assert len(said["storage"]) > 20
    assert set(said["storage"]) - persons - ours == set()
    assert ours & persons == set()


def test_the_removal_knows_every_folder_that_the_code_names() -> None:
    named: dict[str, str] = {}
    for pattern, says in (("packages/*/src/**/*.ts", IN_TYPESCRIPT), ("python/**/*.py", IN_PYTHON)):
        for path in ROOT.glob(pattern):
            inside = path.relative_to(ROOT).as_posix()
            if inside.startswith("python/tests/"):
                continue
            for name in says.findall(path.read_text(encoding="utf-8")):
                named.setdefault(name, inside)
    assert {"config", "state", "evals"} <= named.keys() and len(named) > 12
    # The installed program is no data: the place itself is removed with it.
    ours = {*manifest()["home"]["names"], PROGRAM}
    assert PROGRAM not in manifest()["home"]["names"]
    assert {name: path for name, path in named.items() if name not in ours} == {}
