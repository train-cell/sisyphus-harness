/** `hooks`, `hooks approve` and `hooks withdraw`: small programs that look at each step of a run, and which of them may (plan §12, §6.1). */
import { approveHook, type ListedHook, listHooks, withdrawHook } from "@harness/hooks";
import { BRAND, type KernelClient } from "@harness/protocol";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { type Look, table, wrapped } from "../show/look.ts";
import { everySign, everySignInLines } from "../show/signs.ts";
import { EVERY_MODEL, HOOKS, storedFlags, storeFlag } from "../work/flags.ts";
import { hookFoldersLive } from "../work/hook-places.ts";

export const hooks: Command = {
  name: "hooks",
  places: [],
  options: {},
  summary: "the hooks that are here, and which of them run",
  help: `A hook runs only after you have approved exactly its text. off: never approved. ready: runs. blocked: approved, and something is wrong
now. broken: cannot be approved.`,
  async run({ output, kernel, look }) {
    const listed = await all(kernel);
    const isOn = kernel.hasHome && (await switchedOn(await kernel.system()));
    output.result({ is_on: isOn, hooks: listed.map(plain) }, () =>
      isOn || !listed.some(({ state }) => state !== "off" && state !== "broken")
        ? listText(listed, look)
        : `${listText(listed, look)}\n${look.warn(`Hooks are switched off, so none runs. To switch them on: ${BRAND.command} flags set ${HOOKS.flag_id} on`)}`,
    );
    return EXIT.success;
  },
};

export const hooksApprove: Command = {
  name: "hooks approve",
  places: ["ID"],
  options: { yes: { type: "boolean", short: "y" } },
  summary: "let one hook run",
  help: `Shows what it does and asks. The approval is for exactly this text: after a change it is asked for again.
  -y, --yes       do not ask again. Needed where there is no terminal`,
  run: approveOne,
};

export const hooksWithdraw: Command = {
  name: "hooks withdraw",
  places: ["ID"],
  options: {},
  summary: "let a hook run no more",
  help: "Runs that go on notice it before their next step.",
  async run({ given, output, kernel }) {
    const hook = await one(kernel, given.places[0] ?? "");
    await withdrawHook(kernel.appHome, hook.hook_id);
    output.result({ hook_id: hook.hook_id, state: "off" }, () => `✓ ${hook.hook_id} does not run`);
    return EXIT.success;
  },
};

const UNCHANGED = "nothing was changed";

async function approveOne(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const hook = await one(kernel, given.places[0] ?? "");
  const { hook_id, state, source, problem } = hook;
  if (source === null || state === "broken")
    throw new UsageError(`${hook_id} cannot be approved: ${problem ?? "it has no text"}`);
  // The home belongs to the kernel, and the kernel has the rule by which a hook may start.
  const owner = await kernel.owner();
  const isOn = await switchedOn(owner);
  if (state === "ready" && isOn) {
    output.result(plain(hook), () => `✓ ${hook_id} runs already`);
    return EXIT.success;
  }
  output.note(wholeText(hook, look));
  if (!isOn) output.note(look.warn("hooks are switched off now. A yes switches them on, too"));
  if (given.options.yes !== true) {
    if (!hasPerson(io))
      throw new PersonNeeded("nobody can be asked here. Look at the text above and add --yes");
    if (!(await askYes(io, "Let exactly this run at every such step?", UNCHANGED)))
      throw new PersonNeeded(UNCHANGED);
  }
  await approveHook(kernel.appHome, source, new Date().toISOString());
  if (!isOn) await switchOn(owner);
  output.result({ ...plain(hook), state: "ready", problem: null }, () =>
    look.good(`✓ ${hook_id} runs from the next run on`),
  );
  return EXIT.success;
}

/** For every model. A model with a row of its own keeps it, and `flags` shows it. */
const rowOf = async (client: KernelClient) =>
  (await storedFlags(client)).find(
    (row) => row.flag_id === HOOKS.flag_id && row.model_id === EVERY_MODEL,
  );
const switchedOn = async (client: KernelClient) => (await rowOf(client))?.value.value === true;

async function switchOn(owner: KernelClient): Promise<void> {
  const on = { kind: "switch", value: true } as const;
  await storeFlag(owner, HOOKS, on, EVERY_MODEL, await rowOf(owner));
}

const all = async (kernel: Invocation["kernel"]): Promise<ListedHook[]> =>
  listHooks({
    appHome: kernel.appHome,
    folders: [...(await hookFoldersLive(kernel, kernel.appHome))],
  });

async function one(kernel: Invocation["kernel"], id: string): Promise<ListedHook> {
  const listed = await all(kernel);
  const hook = listed.find(({ hook_id }) => hook_id === id);
  if (hook !== undefined) return hook;
  const known = listed.map(({ hook_id }) => hook_id).join(", ");
  throw new UsageError(
    `there is no hook "${id}". ${known === "" ? "None is here" : `There are: ${known}`}`,
  );
}

const plain = ({ hook_id, state, source, problem }: ListedHook) => ({
  hook_id,
  state,
  event: source?.manifest.event ?? null,
  security: source?.manifest.security ?? false,
  sha256: source?.sha256 ?? null,
  problem,
});

const SIGN: Readonly<Record<ListedHook["state"], string>> = {
  off: "-",
  ready: "✓",
  blocked: "!",
  broken: "✗",
};

function listText(listed: readonly ListedHook[], look: Look): string {
  if (listed.length === 0) return "No hook is here.";
  const rows = listed.map(({ hook_id, state, source, problem }) => [
    `${SIGN[state]} ${state}`,
    hook_id,
    problem ?? `${source?.manifest.event ?? ""}${source?.manifest.security ? ", can refuse" : ""}`,
  ]);
  return table(rows, look.width);
}

/** Everything that the approval is for. Nothing is left out, whatever its length. */
function wholeText({ hook_id, source, problem }: ListedHook, look: Look): string {
  if (source === null) return hook_id;
  const { manifest, script, sha256 } = source;
  const { event, tool_pattern, security, timeout_ms, command } = manifest;
  const facts = [
    `runs at     ${event}${tool_pattern === undefined ? "" : ` for ${tool_pattern}`}`,
    `can refuse  ${security ? "yes. When it fails, the step does not happen" : "no"}`,
    `starts      ${command.join(" ")} (at most ${timeout_ms} ms)`,
    `digest      ${sha256}`,
    ...(problem === null ? [] : [`now         ${problem}`]),
  ];
  return [
    look.strong(hook_id),
    ...facts.map((fact) => wrapped(everySign(fact), look.width)),
    ...(script === null ? [] : ["", everySignInLines(script)]),
  ].join("\n");
}
