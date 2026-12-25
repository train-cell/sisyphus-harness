# Plugins: writing an organ, checking it, and admitting a stranger's

This guide is for someone who writes an organ (a plugin) for the harness, and for the owner who admits one. It covers the SDK
(`packages/organ-sdk`), the eight templates (`templates/organs`) and the conformance kit (`organ-sdk check`). The rules are the ones the
code enforces; where the kernel or the sandbox does not yet enforce a rule, this guide says so.

## The folder

An organ is a folder:

| File | What it is |
| --- | --- |
| `organ.json` | The manifest: id, owner, purpose, kind, ring, version, rights, prompt cost, tests, uninstall steps. |
| `entry.mjs` | The program, if the kind has one. The kit always runs it as `entry.mjs`. |
| `cases.json` | The plugin's own cases (see below). Data beside the plugin; the model never reads it. |
| `checksums.json` | Written when the folder is packed. Every file's SHA-256 and the version digest. |
| other files | Text the organ needs, such as `SKILL.md`, a README or a fixture for a test. |

A file must be UTF-8 text without NUL bytes. Any other file is refused with `ERR_ENCODING`. Names must not contain hidden characters
(`ERR_FILE_NAME`). Links, empty folders and devices are refused.

Greek and English text are both fine. Greek text is the normal case in this project; tests of language-touching behaviour must cover
Greek, English and mixed text.

## Kinds and rings (H3)

The kind says what the organ does; the ring says how much trust its code needs. The SDK and the kernel refuse a kind in a ring that
is not in its row.

| Kind | Rings it may be delivered in | Notes |
| --- | --- | --- |
| `skill_hook` | 2A (text), 2B (a script) | A script may run as a lifecycle hook. |
| `tokenizer` | 2A (data), 2B (sandboxed script), 1 (adapter) | |
| `toolpack` | 2B, 1 | |
| `automation` | 2B | |
| `gateway` | 1 | Host code. |
| `backend` | 1 | Host code. |
| `surface` | 1 | A studio panel or a CLI command. |
| `memory_context` | 2A, 1 | |

A file is at least 2B when it is not UTF-8 text with one of the endings `md`, `json`, `toml`, `yaml` or `txt`; when it is a script
(`sh`, `bash`, `zsh`, `py`, `rb`, `pl`, `js`, `mjs`, `cjs`, `ts`, `ps1`, `command`) or has the executable bit or a shebang; or when it is
an HTML page, an archive, or a JSON, TOML or YAML file with a `command` key at any depth. A Markdown file is data, so its code fences
are not run. A file of host code (`rs`, `c`, `go`, `swift`, and so on) is Ring 1. The ring of the organ is the strictest of its kind's
floor and its files. A renamed script keeps its ring: a shebang under a text name is still 2B.

A manifest that declares a ring that is less strict than its content is refused with `ERR_RING_TOO_LOW`.

## Rights and scopes

The manifest lists the rights the organ needs, each with its scopes. The names are the eighteen permissions of the kernel schema.

- A right may only be declared with the scope the sandbox can give. `fs_read` and `fs_write` take `"."` (the whole project).
  A narrower folder is refused with a sentence that says so (`ERR_SCOPE_UNSUPPORTED`).
- `process_exec` names the programs of the plugin (`entry.mjs`) or `"."`. A name that is not a program of the plugin is refused.
- `network_connect` cannot be declared yet: the sandbox cannot give one host. It is refused.
- The kernel checks the other rights at each use, so only `"."` is accepted for them until the kernel can check a narrower scope.
- A right is refused at run time when it is not declared (`ERR_RIGHT_NOT_DECLARED`). The sandbox refuses an undeclared file, network,
  program or secret access; the tests in `test/refusals.test.ts` show it.

A script's rights come from the manifest, never from its name: a program can only do what its declared rights allow.

## The program

The program exports `run(input)`. It returns the answer as JSON. It refuses with an `Error` whose `code` property is an `ERR_…`
code:

```js
const refuse = (code) => Object.assign(new Error(code), { code });
export async function run(input) {
  if (typeof input.text !== "string") throw refuse("ERR_SHAPE");
  return { accepted: true };
}
```

The host reads the answer as the last JSON line the program prints. An answer above 64 KiB is not read. A program that hangs is stopped.
The host keeps the program's errors: a refusal of a plugin is its own code, not a generic one.

## The cases

`cases.json` holds the plugin's own cases, judged outside the sandbox:

```json
{ "negative": [{ "case_id": "n-1", "input": { "text": 7 }, "refuse": "ERR_SHAPE" }],
  "positive": [{ "case_id": "p-1", "input": { "text": "Γεια" } }] }
```

- At least **ten** counted negative cases are needed (`ERR_TOO_FEW_NEGATIVE` otherwise).
- Cases with the same input count once (`negative_duplicates`).
- A case counts for nothing when a control gives the same answer: the same program with an empty entry, or the kit's fixed probe,
  which refuses every input with `ERR_PROBE`. A case that names `ERR_PLUGIN` or `ERR_PROBE` counts for nothing too.
- A counted case passes when the plugin refuses that input with exactly the stated code. A case that is not refused as stated is
  named in the `negative_battery` check.
- At least one positive input must be accepted (`positive_accepted`). A plugin that refuses everything proves nothing.

A text-only organ has no program, so its cases cannot run and it cannot pass. A skill that needs a checked hook has a 2B program.

## The conformance kit

```sh
organ-sdk check <folder> [--out <file>]
```

The kit starts its own kernel in a home of its own, under a scratch folder that it makes, and stops it when it is done. It never
reads or writes the rules of the owner's home. The kernel binary is named by `HARNESS_KERNEL_BIN` when it is not the default. The
scratch folder is a temporary folder; the kernel's socket is inside it, and the system allows about 100 bytes for that path, so keep
the path short. The report is JSON: `passed`, the counts of the cases, `prompt_tokens` and
every check. A folder that nobody can read as a plugin has one check, `manifest`, which says why.

Exit codes: `0` every check passed; `1` a check failed; `2` the kit could not run (usage, or a folder that is not there).

A report on the command line is for whoever writes the plugin. It opens no door: nobody can hand one in. For a change that the harness has proposed
the kernel starts the same kit itself (`promotion.check_part`), on the version in its own store, and keeps the receipt that the gate reads.

The checks: `manifest`, `content_scan` (secrets, personal data, hidden characters, found by file and line), `ring_allowed`, `ring_kernel`
(the kernel accepts the ring), `prompt_cost`, `package` (the version digest of a packed copy is the same), `restore_bytes`,
`cases_file`, `cases_run`, `negative_minimum`, `negative_battery`, `positive_accepted`, `own_tests`, `own_tests_not_trivial`,
`host_errors_stay`, `host_hang_stopped`, `host_flood_bounded`.

## Tests of the organ

`organ.json` names at least one test. A test is a command: either a text test or a program of the plugin.

- A text test is the SDK's own program: `["organ-sdk", "text-test", "text-test.json"]`. The fixture names the files, and the words that
  must and must not appear in them.
- Any other test is a `node <file>.mjs` command. It runs in the sandbox with the `process_exec` right.

A test that runs the program must fail when the program is removed (`own_tests_not_trivial`). A text test reads text, so the cases test
the program.

## Prompt cost

The kit measures the prompt cost with the kernel's tokenizer, as the upper bound of the count. It counts every text file except
`organ.json`, `checksums.json`, `cases.json` and the programs. The declared `prompt_cost_tokens` must be at least the measured count and
at most the budget of **2000** tokens (`PROMPT_BUDGET_TOKENS`). The templates declare exactly the measured count.

## Strangers' plugins

A plugin written by someone else is admitted with `admitStranger(folder, { pin, origin, license? })`:

1. It loads like any plugin, so the scan runs first (a secret or personal data is refused at load).
2. The version digest must be the pinned one (`ERR_DIGEST` otherwise).
3. An `imported` plugin needs its license (`ERR_LICENSE`). The license is kept with the admission.
4. The admission approves **nothing**: `granted` is empty. A clean scan approves nothing.

The owner approves named rights with `approveRights(admission, rights)`. Each one must be declared by the plugin. `runnable(admission)` gives the
plugin as a run may see it, with only the approved rights declared; a right that was not approved is then refused as undeclared.

A new version is never taken over by itself. `renew(previous, folder, pin)` needs the owner's new pin. When the rights of the new version
differ, it is refused with `ERR_RIGHT_CHANGED`, and the owner approves it again. When they are the same, the approvals carry over.

## Templates

`templates/organs/` holds one template per kind, each with 11 counted negative cases and 2 positive ones, its own text test and its
uninstall steps:

`skill_hook_template`, `tokenizer_template`, `toolpack_template`, `automation_template`, `gateway_template`, `backend_template`,
`surface_template`, `memory_context_template`.

Copy a template folder, change `organ_id`, `owner` and `purpose`, then run the kit. The templates of ring 1 (gateway, backend, surface,
memory context) ship the decision program that the kit can run; the host adapter is not part of a template.

## A plugin that nobody uses

The harness keeps an account of 30 days for each plugin: the runs that used it and how they ended, the runs that had it at hand, its time, its
tokens in every prompt, and what it costs. From these numbers and fixed rules follows whether it stays. The rules stand in
`python/harness_evolve/homeostasis/rules.py`, and `docs/guides/CLI.md` ("Plugins that nobody needs") tells what the owner sees and does. What
that means for you who write one:

- Say honestly in `organ.json` what it is for. Two plugins of one kind that say nearly the same are shown to the owner together.
- What a plugin says about itself gives it no advantage. Only the kernel's ring says whether it runs code, and only its granted right
  (`secret_use`) that it may use a secret. The tokens that `organ.json` states for the prompt count until a run has measured them.
- A new version has 30 days again, like a new plugin.
- When it is archived, all versions, modes and rights stay, and `plugins restore` brings them back byte for byte.

## What is not enforced yet

These gaps are open. They are not claimed as done anywhere in the SDK.

- The sandbox does not restrict which programs may run: `/usr/bin/curl` and `/bin/ls` start from inside it.
- The kernel's ring ignores the rights of `organ.json`, so a skill of text that declares `fs_write` is 2A in the kernel and 2B in the SDK. For
  the content alone both follow one table, `evals/contracts/rings.json`.
- Loading, unloading and withdrawing a right in a running call are not wired to the kernel's store operations yet.
