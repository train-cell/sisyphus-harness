"""A removal of the data takes what the program makes in its home, and knows it by its name
(`[home]` in manifest.toml, card M8.1). The names are compared with the ones in the code, so that a
new part cannot leave its folder behind and call it one of the person."""

from __future__ import annotations

import json
import shutil
import subprocess

from contents import ROOT, manifest

ASKS = """
import { STORAGE_ROWS } from "./packages/cli/src/work/storage.ts";
import { pluginFolder } from "./packages/gateways/src/whatsapp/paths.ts";
import { OWN } from "./packages/importers/src/home.ts";
const top = (path) => path.split("/")[0];
console.log(JSON.stringify({
  storage: STORAGE_ROWS.map(({ path }) => top(path)),
  gateways: top(pluginFolder("/").slice(1)),
  own: Object.values(OWN).map(top),
}));
"""


def test_the_removal_knows_every_folder_that_the_program_makes() -> None:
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
    assert {*said["storage"], said["gateways"]} - persons - ours == set()
    assert ours & persons == set()
