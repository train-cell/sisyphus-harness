# Contributing

Thank you for looking. A first contribution can be a public regression case, a translation, a tool
adapter or a UI journey. Each has
[an example to copy and one command that says yes or no](docs/guides/CONTRIBUTE.md#first-contribution).

## Who needs what

| You want to                  | You need                                                             |
| ---------------------------- | -------------------------------------------------------------------- |
| Use a release                | Nothing but the archive. There is no release yet                     |
| Work on the core             | Rust 1.95+, Node 26, pnpm 12, Python 3.12, uv, git                   |
| Work on the web pages        | Node 26 and pnpm 12; browser tests also need Chromium for Playwright |
| Work on optional model parts | A local model server; never needed for tests                         |

No test needs an account, a key, a graphics card or a paid model.

## Supported systems

| System                 | State                                                        |
| ---------------------- | ------------------------------------------------------------ |
| macOS on Apple Silicon | Tested; the reference system                                 |
| Linux                  | Configured in the public check; untested until that has run  |
| Windows                | Not supported yet; optional, planned after the first release |

How to build, test and write a guide stands in [docs/guides/CONTRIBUTE.md](docs/guides/CONTRIBUTE.md).
[GOVERNANCE.md](GOVERNANCE.md) lists the roles and what each may decide.

## The path of a change

1. `scripts/setup.sh`, then repeat a public case offline (`scripts/demo.sh`). The setup also switches on
   the commit hook in `.githooks/` for this repository, and only for this one.
2. Add one failing example.
3. Change the smallest package that fixes it.
4. Run `scripts/check.sh --changed` while you work and `scripts/check.sh` before you commit.
5. Describe before and after. A reviewer repeats it from the revision and the fixture name alone.

Commits need a sign-off (`git commit -s`), which states the
[Developer Certificate of Origin](https://developercertificate.org/). There is no contributor
agreement to sign. The public check refuses a pull request with an unsigned commit.

## Rules that the check enforces

- No secrets, personal paths or personal data. Use `/Users/example` and `example.com`.
- Reused code needs a permitted license, an entry in `reuse/MANIFEST.toml` and the original notice.
- Closed programs are studied through their public pages and by normal use. No copied prompts, nothing decompiled, no leaked source.
  [`reuse/TAKEN.md`](reuse/TAKEN.md) says what came from which project, and what was left out.
- A package from outside is at least one day old. pnpm refuses a younger one itself, and the step `licenses` does it for crates and Python packages.
- Every font, icon, picture, sound and data file needs an `[[asset]]` entry there: origin and license.
  Model weights are never part of the repository.
- No unfinished code: no markers, empty bodies, placeholder returns or hidden errors.
- Generated files come from `scripts/codegen.py` only.
- Text the model always sees has a hard token budget. Growth needs a reason and a review.
- Behavior that touches language is tested in Greek, English and mixed text.

Files listed in `policy/ring0.toml` are protected. A person reviews every change to them.

Pull requests written by a program must say so, link one reproduced problem and stay within the
limit in [GOVERNANCE.md](GOVERNANCE.md).

## Deprecations

What goes away is announced first: a release names it with its replacement and one example of the form: `old thing` works on and prints `use new thing instead`. It works on for two more minor versions at least, and `--version --json` lists it under `deprecated`. Today nothing is deprecated. Versions are semantic. The plugin SDK and the JSON output of the commands are public contracts, so a change to them is a deprecation first. The rule is also in `CHANGELOG.md`.
