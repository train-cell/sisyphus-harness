# @harness/hooks

Small programs of the owner that are asked around the ten events of a run (plan §12, H5). A hook can refuse, ask a person, or make a
call smaller. It can never allow what the rules, the mode or the kernel do not allow.

Hooks are off (`hooks.enabled`), and each one stays off until the owner has approved it.

## Events

| Before something happens: a hook can refuse or ask | After it: a hook only looks |
|---|---|
| `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PreCompact`, `SubagentStart` | `PostToolUse`, `PostCompact`, `SubagentStop`, `Stop`, `OnError` |

- Hooks of one event run one after the other: the lower `priority` first, then by `hook_id`.
- A refusal beats a question, a question beats an allowance. After a refusal no later hook is asked.
- **Security hooks** are all hooks of `PreToolUse` and `SubagentStart`, and every other hook of the left column with `"security": true`. When
  one gives no usable answer (too slow, crashed, wrong JSON, unknown action, a missing or changed file, too much output), the
  answer is no. Any other hook that fails is written down as `hook_error`, and the run goes on.
- `modify` works for `PreToolUse` and `SubagentStart` only. The new arguments are checked against the schema of the tool and judged by the kernel
  again, always in comparison with the call of the model. What needs more than that call becomes a question, or is refused.

## Writing one

A folder with the name of the hook, with `hook.json` (the contract `HookManifest`) and one script:

<!-- check: schema HookManifest -->
```json
{
  "hook_id": "no-friday-deploys",
  "event": "PreToolUse",
  "priority": 200,
  "security": true,
  "timeout_ms": 2000,
  "command": ["node", "guard.mjs"],
  "tool_pattern": "bash|mcp__*"
}
```

Without `timeout_ms` a security hook has 2 seconds and any other one 10. The script reads one JSON text from its standard input
(`HookInput`) and writes one JSON text to its standard output (`HookDecision`), and nothing else:

<!-- check: reason the harness starts it and gives it its input on standard input -->
```js
import { readFileSync } from "node:fs";
const { arguments: values } = JSON.parse(readFileSync(0, "utf8"));
const late = new Date().getDay() === 5 && String(values.command).includes("deploy");
process.stdout.write(JSON.stringify(late ? { action: "ask", reason: "It is Friday." } : { action: "allow", reason: "ok" }));
```

- A script runs in the sandbox of the kernel, and Node gives up the rest: no file, no network, no other program, no variables of ours.
  Only modules with `node:` work.
- `command` can also be a program of the system (`["/usr/bin/jq", "-c", "…"]`). Then only the sandbox holds it, so it could write
  where the run may write. The kernel starts it only when a rule in `config/rules.toml` allows that command. No approval pins
  a file that it reads. So a word that names a file outside the system is refused, and the hook is blocked as soon as the
  project has a file with the name of one of its words.
- `defaults/hooks/` has two examples: `protected-path` and `secret-in-command`.

## Approving

`approveHook(appHome, source, now)` is for a surface of the owner, after it has shown the manifest and the script. It keeps the digest of both in
`config/hooks.json` and adds a rule with the exact text of the script to `config/rules.toml`. So the kernel itself refuses to start
another script without a question. `withdrawHook` takes both back, also from runs that go on. `listHooks` shows what is off, ready,
blocked or broken.

When a file changes after the approval, the hook does not run any more, and the surface says so. A security hook then refuses
until the owner approves it again or takes the approval back: nobody can switch a guard off by breaking its files.

Approve another version of a hook when no run is going on. The rule of the kernel is then for the new text, so a run that began
with the old one has the hook blocked, and a security hook refuses each call. The message says to start a new run.

## Connecting

`connectHooks(options)` gives the hooks of one run, or `null` when the flag is off. Then:

- `runWithHooks(contract, deps, { hooks, asker })` in the place of `runTask` asks around the session, the words of the user, every call and the end.
- A host that asks its hooks itself (`packages/tools`, also for calls inside a script) gets `toolHooks(hooks)`, and the run then has
  `aroundTools: false`.
- `compactionSteps(hooks, contract, turn, signal)` is the `onStep` of a compaction of `packages/context`.
- For subagents call `hooks.dispatch(eventInput("SubagentStart", …), signal)` and `hooks.tell(eventInput("SubagentStop", …), signal)`.
- `hooks.log.executions(turn)` is `hooks_executed` for the snapshot of a turn, without the changed arguments, because a secret could
  stand in them. Whoever saves the snapshot has to pass it on. Each hook is also a span `harness.hook.exec` with the digests of
  the arguments before and after it, and of its reason. The reason itself lies in the store of the project for 14 days, where the
  page of the hooks reads it.

## Limits

- The input of a hook stands in its command, so every program of the same user can read it in the list of processes while the hook
  runs. The kernel refuses a command with a stored secret in it.
- A program of the system that finds its code by itself (`python3 -m x`, `perl -Mx`) is not recognized as one that reads the project.
  Take a script when the hook guards something.
- After the stop of a run a hook has 2 seconds for its answer. Then the run goes on without it, and waits for its end before the receipt.
- When the kernel does not answer at all, a hook is given up 60 seconds after its own time limit. A security hook then refuses.
- The two hooks of the product read names in the text of a call. A program that puts a name together while it runs passes them, and
  the rules and the sandbox of the kernel still hold.
- When the sandbox cannot say that a hook has ended (`ERR_SANDBOX_TEARDOWN`, seen under a very high load), the run ends as
  `failed` with `effect_unknown`, also for a hook that is no guard: the kernel lets such a run change nothing more.
- The script and the input of a hook stand in one command, and the kernel reads 64 KiB of it. A longer request is refused by a security hook.
- A run whose contract has no class of tools that may start a program (`shell`, `test`, `code`, `search`, `mcp`) cannot run hooks, so its
  security hooks refuse.
- When somebody ends a run in the kernel from outside, its last hooks do not run: the kernel starts nothing for a run that has ended.
- `PostToolUse` gets the arguments of the call and how it ended (`result`): whether it went well, the code of the error, and the first and the
  last 2,000 letters of what the model reads. Its answer changes nothing of that.
- One hook costs one start of the sandbox. Tested on macOS only.

To see a run with hooks (first `cargo build -p harness-kernel`): `node packages/hooks/test/show-hooks.ts`
