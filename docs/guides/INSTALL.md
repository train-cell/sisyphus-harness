# Install, upgrade, go back, uninstall

For a Mac with Apple silicon, from the files of a release. You need Node 26 or newer and Python 3.12 (`brew install node python@3.12`, or from
their own pages). Nothing here asks for `sudo`, needs a network, or changes a file outside of the folder that you name. Linux and Windows are not
tested yet. There is no published release today: [the last chapter](#build-a-release-yourself) builds one from a checkout, and it is not signed. The versions come from [package.json](../../package.json) and [pyproject.toml](../../pyproject.toml).

## Install

In the folder with the files of the release:

<!-- check: reason needs a release archive and two releases, a new home folder and the keychain: tested by packaging/tests/test_guide.py -->
```bash install
shasum -a 256 --ignore-missing -c SHA256SUMS
python3.12 installer.py install --archive sisyphus-*-macos-arm64.tar.gz --sums SHA256SUMS --place "$HOME/.sisyphus/program"
export PATH="$HOME/.sisyphus/program/current/bin:$PATH"
sisyphus doctor
sisyphus demo --offline
```

`doctor` looks at this computer and gives the next step for each thing that is missing. A new installation has no model yet. The demo needs none: it plays
a recorded one.
The line with `export` counts for this terminal. To have the command in every new one, add the line to `~/.zshrc` yourself: the installer prints it and
changes nothing.

The [Arena](ARENA.md) and the [trial of a change](PROMOTION.md) judge tasks in Rust too, so these two need `rustc` in the `PATH` (`brew install rust`).
Daily work does without it.

`--place` can be any new or empty folder of your own into which nobody else can write. The installer refuses
one below a folder that everybody can write into, because somebody could put another program in its place there. In `/tmp` nobody can move what is
yours, so that one counts as safe. `~/.sisyphus/program` is the one in which the [desktop app](DESKTOP.md) looks for the program. Your data
lies beside it in `~/.sisyphus` (or in `APP_HOME`), and an upgrade or an uninstall leaves it alone unless you say otherwise.

Then name a model on this computer, for example one of Ollama, and give it a first task in a project of yours:

<!-- check: help it needs a model server, and `run` asks a model that is set up: a played one in packaging/tests/test_guide.py -->
```bash model
sisyphus models find
sisyphus models add ollama MODEL
sisyphus run "Say in three sentences what this project does"
```

## Upgrade

In the folder with the files of the new release:

<!-- check: reason needs a release archive and two releases, a new home folder and the keychain: tested by packaging/tests/test_guide.py -->
```bash upgrade
python3.12 lifecycle.py upgrade --place "$HOME/.sisyphus/program" --archive sisyphus-*-macos-arm64.tar.gz --sums SHA256SUMS
```

It copies your ledger first, tries the new version on that copy, and only then switches to it. When something fails before the switch, nothing was
changed. When the computer goes off in the middle, the same command with `--resume` goes on, and `rollback` takes it back.

While the program works it refuses and stops nothing for you: leave the program where it is open, and end the background with `sisyphus daemon stop`.
After your last command the kernel stays for half an hour. The refusal gives you the line that ends it at once.

## Go back

<!-- check: reason needs a release archive and two releases, a new home folder and the keychain: tested by packaging/tests/test_guide.py -->
```bash rollback
python3.12 lifecycle.py rollback --place "$HOME/.sisyphus/program"
```

Without `--yes` this only says what would be lost: the work since the upgrade, by table, and each question that you have answered since. With `--yes` the
version of before runs again with the ledger of before, and the ledger of now is kept beside it. Questions that are still open end then, so that no
yes works twice. When the old version can read the ledger of now, the program says so, and with `--keep-data` nothing is lost.
There is one step back, not more.

## Uninstall

<!-- check: reason needs a release archive and two releases, a new home folder and the keychain: tested by packaging/tests/test_guide.py -->
```bash uninstall
python3.12 installer.py uninstall --place "$HOME/.sisyphus/program"
```

This keeps your data and says where it is. To remove that too, delete the stored keys first (`sisyphus key delete NAME`), because they lie in the keychain
of the Mac, and take a phone that you have connected out of your account (`sisyphus gateway whatsapp remove`). Then name the folder yourself:
`--app-home "$HOME/.sisyphus" --remove-data`. It lists what would go, and does it with `--yes`. What you have put into that folder yourself stays, and
so do your own instructions, skills, commands and profiles of models, also the ones that `import home` has copied there. When the program is gone already, the same command removes the
data alone.

## What an installed program does not change

An installed program does not change its own code. What works on that code needs a git checkout of the program, and an installed program has none:

- `sisyphus overlay` with all its commands ([OVERLAY.md](OVERLAY.md));
- `python -m harness_evolve core`, `bundle`, and `prove` of a change of the program ([CORE-CHANGES.md](CORE-CHANGES.md));
- `sisyphus eval experiment` and `sisyphus eval pilot`, because the experiments are work on the harness itself;
- `sisyphus plugin bundle` with names, because the scan that looks for something private lies in the checkout. Without a name it lists what could go.

They stop at once and say so. Run them from a checkout ([README](../../README.md#start-from-a-clone)). Everything else works from the installed
program. Where a guide says `python -m harness_evolve`, the installed one is `"$HOME/.sisyphus/program/current/.venv/bin/python" -m harness_evolve`.

## What works together

What was tried on this version, and what was not. The numbers come from [`manifest.toml`](../../packaging/manifest.toml) and `package.json`.

| Part | Tried | Not tried |
|---|---|---|
| System | macOS on Apple silicon, on the computer that built it only | Linux; a build for Windows is not made ([WINDOWS.md](WINDOWS.md)) |
| Node | 26.0.0 and newer versions of 26 | 27 and newer; an older one is refused |
| Python | 3.12 | every other version |
| The home of an older version | the ledgers of the builds of M2, M3 and M4 ([source](../../packaging/tests/test_older_ledgers.py)) | a home of a newer version is refused and not changed |
| Plugins | the plugin protocol 1.0 | a plugin that asks for another one is refused ([PLUGINS.md](PLUGINS.md)) |
| Model servers | recorded answers of each form of the API, and one server on this computer, once and by hand ([PROVIDERS.md](PROVIDERS.md)) | no paid provider on the internet was asked |

## The desktop app

It is a file of its own beside the archive, `sisyphus-desktop-*-macos-arm64.dmg`, and brings no program: install the archive first, into
`~/.sisyphus/program`. It is not signed, so macOS asks before it opens it for the first time.

## Build a release yourself

In the folder of a checkout that was set up ([README](../../README.md#start-from-a-clone)). It takes some minutes and no network:

<!-- check: reason it builds the whole release, which takes minutes; the second line wants two of them -->
```bash
(source scripts/env.sh && python3.12 packaging/release.py --out FOLDER)
python3.12 packaging/compare.py FOLDER OTHER_FOLDER
```

Two tests build the kernel of a release and start it. Such a kernel writes into the real keychain of whoever starts it. So your own computer leaves these
two out: every check lists them as skipped, with this reason. A computer of GitHub is thrown away after the check, and there the file
`.github/workflows/ci.yml` asks for them with `HARNESS_RELEASE_KERNEL=build`. GitHub Actions is off until the owner switches it on, so
today nobody runs them. Each build of a release looks at its kernel itself, and refuses one that has a hook for tests in it.

`FOLDER` is a new one, and the files that this page speaks of are in it afterwards. Built from the same commit with the same compilers, the archive is the same
byte for byte, wherever it was built. So you can check a release of somebody else with one of your own: `compare.py` names each difference between
two of them with its reason, such as the time in `provenance.intoto.json`, and says so when it knows none.
