"""What a person gets to decide with: a folder in their home (plan §10.8 step 10, H10).

It holds the patch, the commit that it belongs to, what the gate has said with every check, and how
to take the change back. There is one only for a change that the gate has accepted, and the kernel
gives that word only when it has its own mark on it. The word names the version by its digest, so
the folder can be made again from the store, and one that says something else is seen.
Nothing here merges, pushes or asks anybody.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import shlex
import tempfile
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import FILE, Entry, Git, blob_id, tree_id
from harness_eval.gate.trial import FILE as DECLARATION
from harness_protocol.brand_generated import COMMAND
from harness_protocol.client import KernelClient

from harness_evolve.core.pipeline import CORE
from harness_evolve.core.tried import BASE
from harness_evolve.core.workplace import guard
from harness_evolve.economics.used import folder_for
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json
from harness_evolve.propose.part import version_files
from harness_evolve.propose.runs import GONE
from harness_evolve.suites import ROOT

FORM: Final = 1
PATCH, ABOUT, GUIDE, PROOFS = "change.patch", "bundle.json", "REVERT.md", "evidence"
REPORT: Final = "REPORT.md"
RING0_LIST: Final = "policy/ring0.toml"
FROZEN: Final = "evals/frozen/FROZEN.sha256"
CURRENT, OUTDATED = "current", "outdated"
_DIFF: Final = (
    "diff",
    "--binary",
    "--full-index",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
)
_GUIDE: Final = """\
# {candidate_id}

{change}

This folder is a proposal. Nothing of it is in the program yet, and nothing here does that by
itself.

## Try it

The patch belongs to the commit `{commit}`.

```sh
git switch -c {branch} {commit}
git apply --index {patch}
git write-tree   # says {tree}
bash scripts/check.sh --full
```

Some tests cannot run while a change is judged, because they need the network of this computer, a
sandbox of their own or the tasks that a change is measured with. {share} The report names them. The
full check runs them too, and those of the languages that the change does not touch.
{near}
## Take it

1. Say yes to it: `{command} evolve approve {candidate_id}`. When it does not wait for you yet, the
   engine's `rollout` has to run once before that.
2. Put it on your own branch: `{command} overlay take {candidate_id}` makes one commit of it there,
   and the next releases come under it (docs/guides/OVERLAY.md; `overlay begin` makes the branch
   once). Or commit it on the branch of the
   trial and merge it as you merge everything else.
3. Build the program again and start it. The engine's `rollout` then finds the change in the code
   and writes down that it is in use. If you merge something else than this patch, the change ends
   as undecided, because nobody has measured that.

## Take it back

```sh
{command} overlay drop {candidate_id}            # when it is on your overlay
git revert <the commit that you have made of it>  # when you have merged it yourself
```

Then `{command} undo {candidate_id}` writes that down too.

The program reads nothing out of this folder, so you can delete it at any time.
"""
_GUIDE_NEAR: Final = """
These of them know most of the changed code. Run them first, and once more after the merge:

```sh
{command}
```
"""
_REPORT: Final = """\
# What was found out about {candidate_id}

{change}

**Why:** {weakness}

## The comparison with the program as it is

The gate says **{decision}**, and you decide by merging. Each line has the number that decided and
what it was compared with.

| Check | State | Number | Needed | In words |
| --- | --- | --- | --- | --- |
{checks}

## The code itself

The judge started by the kernel has compared the change with the commit `{base_commit}`. It has made
{passed} of {total} checks, and all of these have passed. {refused} of {refusals} tests of what the
code refuses were seen to fail on a wrong version.

{not_noticed}

{not_judged}

## What only a person changes

The kernel was asked about each of these files, and none is on the protected list
(`{ring0}`, `{ring0_sha256}`). The tasks that every change is measured with are those
of `{frozen}` (`{frozen_sha256}`).

{paths}

## Who has written it

{authors}. The costs stand in `{about}`.
"""


def bundles(app_home: Path) -> Path:
    return app_home / "store" / "prs"


def write(
    system: KernelClient, app_home: Path, candidate_id: str, *, checkout: Path = ROOT
) -> Path:
    """The bundle of a change that the gate has accepted. Asked again it is the same one."""
    place = bundles(app_home) / candidate_id
    proposal, said = _accepted(system, candidate_id)
    if place.is_dir():
        return place
    if ended := _ended(proposal):
        raise EvolveFailure("ERR_NOT_ACCEPTED", ended)
    files = _made(system, app_home, proposal, said, checkout)
    with _alone(place.parent):
        # Somebody else can have made it meanwhile.
        if not place.is_dir():
            beside = place.with_name("next")
            remove_tree(beside)
            (beside / PROOFS).mkdir(mode=0o700, parents=True)
            for name, data in files.items():
                (beside / name).write_bytes(data)
            beside.rename(place)
    return place


@contextmanager
def _alone(folder: Path) -> Iterator[None]:
    """One writer at a time. `prove` makes the folder at its end, and a person can ask for it in the
    same moment. The system opens the lock when its program ends, however it ends."""
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (folder / ".lock").open("ab") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        yield


def _ended(proposal: Json) -> str:
    """The gate has said yes to the version, and the person counts more: they did not want the
    change, have taken it out again, or have other code by now."""
    status = proposal["candidate"]["status"]
    return f"it has ended: {status}" if status in GONE else ""


def _made(
    system: KernelClient, app_home: Path, proposal: Json, said: Json, checkout: Path
) -> dict[str, bytes]:
    """The files of the bundle, from what the store, the kernel and the repository hold."""
    candidate = proposal["candidate"]
    candidate_id = candidate["candidate_id"]
    place = bundles(app_home) / candidate_id
    trial = folder_for(app_home, candidate_id)
    if trial is None or not (trial / BASE).is_file():
        raise EvolveFailure("ERR_NO_EVIDENCE", "nobody has tried this change of the program here")
    git, commit = Git(checkout), json.loads((trial / BASE).read_text(encoding="utf-8"))
    try:
        base = git.entries(commit)
    except CoreError:
        text = f"the commit {commit} that it starts from is not in this repository any more"
        raise EvolveFailure("ERR_STALE_BASE", text) from None
    versions = [
        _files(system, app_home, candidate["artifact_id"], candidate[name])
        for name in ("baseline_sha256", "candidate_sha256")
    ]
    like = next(iter(base.values())).blob
    tree = dict(base)
    for path, data in versions[0].items():
        if path not in base or blob_id(data, like) != base[path].blob:
            raise EvolveFailure("ERR_STALE_BASE", f"{path} is not what the change starts from")
        if path not in versions[1]:
            del tree[path]
    for path, data in versions[1].items():
        mode = base[path].mode if path in base else FILE
        tree[path] = Entry(mode, blob_id(data, like))
    wanted = tree_id(tree)
    patch = _patch(git, commit, tree, versions[1], wanted)
    receipt = system.call("promotion.check_part", {"candidate_id": candidate_id})
    paths = sorted(path for path in {*base, *tree} if base.get(path) != tree.get(path))
    # The kernel has said it when the change was proposed. The list can have grown since then.
    guard(system, checkout, paths)
    about: Json = {
        "schema_version": FORM,
        "candidate_id": candidate_id,
        "candidate_sha256": candidate["candidate_sha256"],
        "change": proposal["contract"]["change"],
        "weakness": proposal["contract"]["weakness"],
        "base": {"commit": commit, "tree": git.tree_of(commit)},
        "candidate_tree": wanted,
        "paths": paths,
        "patch_sha256": hashlib.sha256(patch).hexdigest(),
        "frozen_sha256": _digest(git, base, FROZEN),
        "ring0": {"list_sha256": _digest(git, base, RING0_LIST), "asked": paths, "touched": []},
        "decision": said,
        "checks": receipt,
        "economics": proposal["economics"],
        "authors": proposal.get("authors", []),
        "trial": trial.name,
    }
    command = how_to_run(receipt.get("near_not_judged", []))
    guide = _GUIDE.format(
        candidate_id=candidate_id,
        command=COMMAND,
        change=about["change"],
        commit=commit,
        branch=f"evolve/{candidate_id}",
        patch=shlex.quote(str(place / PATCH)),
        tree=wanted,
        share=_share(receipt),
        near=_GUIDE_NEAR.format(command=command) if command else "",
    )
    return {
        PATCH: patch,
        ABOUT: (json.dumps(about, ensure_ascii=False, indent=2) + "\n").encode(),
        GUIDE: guide.encode(),
        REPORT: _report(about).encode(),
        **{
            f"{PROOFS}/{name}": (trial / name).read_bytes()
            for name in (DECLARATION, BASE)
            if (trial / name).is_file()
        },
    }


def what_no_new_test_notices(receipt: Json) -> str:
    """The judge lets a change pass when few of its new lines are asked about by nobody. A person
    who reads the patch begins with them."""
    places = receipt.get("not_noticed")
    if places is None:
        return "Nobody has said which new lines no new test asks about."
    text = "The new tests have noticed every small mistake that was made in the new lines."
    if places:
        text = "No new test asks what the code does in these places. Read them yourself:\n\n"
        text += _in_lines(places)
    known = receipt.get("known_before", {})
    if known.get("mistakes"):
        files = ", ".join(f"`{path}`" for path in known["test_files"])
        text += (
            f"\n\n{known['mistakes']} more were noticed by old tests alone, so what the code does "
            "there is not new, and they were not counted. "
            f"These tests stand in {files}."
        )
    return text


def _in_lines(names: Sequence[str]) -> str:
    return "\n".join(f"- `{name.replace('`', chr(39))}`" for name in names)


def _share(receipt: Json) -> str:
    """How much of what could be asked the yes of the judge stands on."""
    count, judged = receipt.get("not_judged", 0), receipt.get("judged")
    if judged is None:
        # An older judge has not counted them.
        return f"{count} tests could not be judged."
    whole = judged + count
    part = f" ({100 * judged // whole} %)" if whole else ""
    return f"The judge has judged {judged} of {whole} old tests{part}."


def how_to_run(files: Sequence[str]) -> str:
    """One line for a shell that runs these test files where nothing is closed to them."""
    of = {end: [one for one in files if one.endswith(end)] for end in (".ts", ".py", ".rs")}
    lines = [
        ["pnpm", "exec", "vitest", "run", *of[".ts"]] if of[".ts"] else [],
        ["uv", "run", "pytest", "--import-mode=importlib", *of[".py"]] if of[".py"] else [],
        *(
            ["cargo", "test", "-p", one.split("/")[1], "--test", Path(one).stem]
            for one in of[".rs"]
        ),
    ]
    return " && ".join(shlex.join(line) for line in lines if line)


def what_was_not_judged(receipt: Json) -> str:
    """What the judge has not seen, so that nobody takes its yes for more than it is."""
    count, names = receipt.get("not_judged", 0), receipt.get("not_judged_tests", [])
    text = ""
    if "judged" in receipt:
        why = " The others do not work behind its wall, also without the change." if count else ""
        text = f"{_share(receipt)}{why}\n\n"
    if near := receipt.get("near_not_judged"):
        text += "These old test files know most of the changed code, and not all of their tests "
        text += f"could be judged:\n\n{_in_lines(near)}\n\n"
    text += f"{count} tests could not be judged"
    if names:
        more = f"\n- and {count - len(names)} more" if count > len(names) else ""
        text += f":\n\n{_in_lines(names)}{more}\n"
    else:
        text += ".\n"
    languages = [f"{one['files']} files in {one['language']}" for one in receipt.get("not_run", [])]
    if languages:
        text += "\nThe change does not touch these tests, and nobody has started them: "
        text += f"{', '.join(languages)}.\n"
    return text.rstrip()


def _report(about: Json) -> str:
    """The same for somebody who reads it."""
    receipt = about["checks"]
    lines = [
        [one["check"], one["state"], _number(one["value"]), _number(one["needed"]), one["text"]]
        for one in about["decision"]["checks"]
    ]
    return _REPORT.format(
        candidate_id=about["candidate_id"],
        change=about["change"],
        weakness=about["weakness"],
        decision=about["decision"]["decision"],
        checks="\n".join(f"| {' | '.join(map(_cell, line))} |" for line in lines),
        passed=receipt["checks_passed"],
        total=receipt["checks_total"],
        refused=receipt["negative_refused"],
        refusals=receipt["negative_total"],
        base_commit=receipt["base_commit"],
        not_noticed=what_no_new_test_notices(receipt),
        not_judged=what_was_not_judged(receipt),
        ring0=RING0_LIST,
        ring0_sha256=about["ring0"]["list_sha256"],
        frozen=FROZEN,
        frozen_sha256=about["frozen_sha256"],
        paths="\n".join(f"- `{path}`" for path in about["paths"]),
        authors=", ".join(f"`{one['provider_id']}/{one['model_id']}`" for one in about["authors"])
        or "Nobody knows",
        about=ABOUT,
    )


def _number(value: float | None) -> str:
    return "" if value is None else f"{value:g}"


def _cell(text: str) -> str:
    return " ".join(text.split()).replace("|", "\\|")


def _proposal(system: KernelClient, candidate_id: str) -> Json:
    cursor = None
    while True:
        page = system.call("promotion.candidates", {"limit": 100, "cursor": cursor})
        for one in page["items"]:
            if one["candidate"]["candidate_id"] == candidate_id:
                found: Json = one
                return found
        if (cursor := page["next_cursor"]) is None:
            raise EvolveFailure("ERR_CANDIDATE", "nobody has proposed this change")


def kind_of(system: KernelClient, candidate_id: str) -> str:
    return str(_proposal(system, candidate_id)["candidate"]["artifact_type"])


def _accepted(system: KernelClient, candidate_id: str) -> tuple[Json, Json]:
    """The word of the gate as the kernel has it now. One without the mark of the kernel is none."""
    proposal = _proposal(system, candidate_id)
    if proposal["candidate"]["artifact_type"] != CORE:
        raise EvolveFailure("ERR_PART", "this is no change of the program itself")
    said: Json | None = system.call("promotion.decision", {"candidate_id": candidate_id})
    if said is None or said["decision"] != "accept":
        how = "nothing" if said is None else said["decision"]
        raise EvolveFailure("ERR_NOT_ACCEPTED", f"the gate has said {how} about it")
    return proposal, said


def _files(
    system: KernelClient, app_home: Path, artifact_id: str, sha256: str
) -> Mapping[str, bytes]:
    wish: Json = {"artifact_id": artifact_id, "sha256": sha256}
    return version_files(app_home, system.call("store.get_manifest", wish))


def _digest(git: Git, base: Mapping[str, Entry], path: str) -> str | None:
    if path not in base:
        return None
    [(_, data)] = git.blobs([base[path].blob])
    return hashlib.sha256(data).hexdigest()


def _patch(
    git: Git, commit: str, tree: Mapping[str, Entry], new: Mapping[str, bytes], wanted: str
) -> bytes:
    """Made and tried in a repository of its own, which only reads the objects of the real one. So
    nothing is written into the repository of the person, and what it says about filters and
    programs for a diff does not count."""
    letters = "sha1" if len(commit) == 40 else "sha256"
    with tempfile.TemporaryDirectory(prefix="hc-") as folder:
        place = Path(folder).resolve()
        Git(place).ask("init", "-q", "--bare", f"--object-format={letters}")
        own = {"GIT_ALTERNATE_OBJECT_DIRECTORIES": str(git.objects())}
        one = Git(place, GIT_INDEX_FILE=str(place / "one"), **own)
        for data in new.values():
            one.ask("hash-object", "-w", "--stdin", "--no-filters", given=data)
        listed = b"".join(
            b"%s %s\t%s\0" % (entry.mode.encode(), entry.blob.encode(), os.fsencode(path))
            for path, entry in tree.items()
        )
        one.ask("update-index", "-z", "--index-info", given=listed)
        made = one.line("write-tree")
        patch = one.ask(*_DIFF, git.tree_of(commit), made)
        two = Git(place, GIT_INDEX_FILE=str(place / "two"), **own)
        two.ask("read-tree", commit)
        two.ask("apply", "--cached", "--whitespace=nowarn", given=patch)
        if not patch or made != wanted or two.line("write-tree") != wanted:
            raise EvolveFailure("ERR_PATCH", "the patch does not give the code that was tried")
        return patch


def state_of(
    system: KernelClient, app_home: Path, candidate_id: str, *, checkout: Path = ROOT
) -> Json:
    """Whether what was measured still belongs to the program of now. The evidence of a change is
    old as soon as the program that it starts from is another one, or somebody has touched the
    patch."""
    place = bundles(app_home) / candidate_id
    try:
        names = [one for one in sorted(place.rglob("*")) if not one.is_dir()]
        there = {one.relative_to(place).as_posix(): one.read_bytes() for one in names}
        about = json.loads(there[ABOUT])
        decision, economics = about["decision"], about["economics"]
    except (OSError, ValueError, KeyError, TypeError):
        raise EvolveFailure("ERR_BUNDLE", "there is no such bundle, or it is damaged") from None
    git, why = Git(checkout), []
    proposal, said = _accepted(system, candidate_id)
    if ended := _ended(proposal):
        why.append(ended)
    if said != decision:
        why.append("the gate has said something else since then")
    try:
        # What the change has cost goes on growing, and nobody has to try it again because of that.
        made = _made(system, app_home, {**proposal, "economics": economics}, decision, checkout)
    except (CoreError, EvolveFailure) as problem:
        # The program is another one, or what was found out about the change is gone.
        return {"candidate_id": candidate_id, "state": OUTDATED, "why": [*why, problem.message]}
    changed = sorted(one for one in {*made, *there} if made.get(one) != there.get(one))
    why += [f"{one} was changed" for one in changed]
    about = json.loads(made[ABOUT])
    if git.tree_of(git.commit()) != about["base"]["tree"]:
        base = git.entries(about["base"]["commit"])
        now = git.entries(git.commit())
        moved = sorted(path for path in {*base, *now} if base.get(path) != now.get(path))
        ours = sorted(set(moved) & set(about["paths"]))
        more = f", also in {', '.join(ours[:5])}" if ours else ""
        why.append(f"the program has changed since then in {len(moved)} files{more}")
    return {"candidate_id": candidate_id, "state": OUTDATED if why else CURRENT, "why": why}
