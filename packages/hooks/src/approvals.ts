/**
 * What the owner has approved (plan §6.1, Ring 2B): `config/hooks.json` in the home of the harness, which no run can reach. An
 * approval is for one manifest and one text of its script, by their digest. The manifest is kept with it. So a security hook
 * whose files are gone is still known, and refuses instead of being forgotten.
 */
import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { canonicalJson, decode, parseStrict } from "@harness/protocol";
import { HookError, isMissing } from "./errors.ts";
import type { HookManifest } from "./events.ts";
import { changeFile, readOwned } from "./files.ts";
import { systemNode, wordsOf } from "./program.ts";
import { ruleText, withRule } from "./rule.ts";
import type { HookSource } from "./source.ts";

export interface Approval {
  readonly sha256: string;
  readonly approved_at: string;
  readonly manifest: HookManifest;
}

const MAX_BYTES = 1 << 20;
/** More than the snapshot of a turn can hold for one event. */
export const MAX_HOOKS = 256;
const CODE = "ERR_HOOK_APPROVALS";
const SHA256 = /^[0-9a-f]{64}$/;

export const approvalsPath = (appHome: string) => join(appHome, "config", "hooks.json");
const rulesPath = (appHome: string) => join(appHome, "config", "rules.toml");

/** By hook ID. No file means that nothing is approved. A file that cannot be used is an error, because it may name a guard. */
export async function readApprovals(appHome: string): Promise<ReadonlyMap<string, Approval>> {
  return parse(await readOwned(approvalsPath(appHome), MAX_BYTES, CODE));
}

function parse(text: string | null): Map<string, Approval> {
  const found = new Map<string, Approval>();
  if (text === null) return found;
  try {
    const file = parseStrict(text, MAX_BYTES) as { version?: unknown; approved?: unknown };
    if (file?.version !== 1 || !Array.isArray(file.approved)) throw new TypeError("another form");
    for (const { sha256, approved_at, manifest } of file.approved as Approval[]) {
      if (!SHA256.test(sha256) || typeof approved_at !== "string") throw new TypeError("no digest");
      const known = decode("HookManifest", manifest);
      if (found.has(known.hook_id)) throw new TypeError("a hook is there twice");
      found.set(known.hook_id, { sha256, approved_at, manifest: known });
    }
  } catch {
    // intentionally ignored: which line is wrong helps nobody here, and the text of the file does not belong into an error
    throw new HookError(
      CODE,
      "config/hooks.json cannot be read, so nobody knows which hooks guard",
    );
  }
  return found;
}

/** Says whether the file is still the one that was read, without reading it. */
export async function stampOf(appHome: string): Promise<string> {
  try {
    const { dev, ino, size, ctimeNs } = await lstat(approvalsPath(appHome), { bigint: true });
    return `${dev}:${ino}:${size}:${ctimeNs}`;
  } catch (error) {
    return isMissing(error) ? "none" : "unreadable";
  }
}

async function change(appHome: string, act: (all: Map<string, Approval>) => void): Promise<void> {
  await changeFile(approvalsPath(appHome), MAX_BYTES, CODE, (text) => {
    const all = parse(text);
    act(all);
    if (all.size > MAX_HOOKS) throw new HookError(CODE, `at most ${MAX_HOOKS} hooks are approved`);
    return `${canonicalJson({ version: 1, approved: [...all.values()] })}\n`;
  });
}

const changeRules = (appHome: string, hookId: string, rule: string | null) =>
  changeFile(rulesPath(appHome), MAX_BYTES, "ERR_HOOK_RULE", (text) =>
    withRule(text, hookId, rule),
  );

/**
 * The owner says yes to exactly this hook. Only a surface of the owner calls it, after it has shown the manifest and the script. The rule
 * comes first: without the approval it starts nothing, and an approval without its rule would refuse everything.
 */
export async function approveHook(
  appHome: string,
  source: HookSource,
  nowUtc: string,
  node: () => string = systemNode,
): Promise<void> {
  const { manifest, script, sha256 } = source;
  const { hook_id } = manifest;
  await mkdir(join(appHome, "config"), { recursive: true, mode: 0o700 });
  const rule = script === null ? null : ruleText(hook_id, wordsOf(source, node));
  if (rule !== null || (await hasRules(appHome))) await changeRules(appHome, hook_id, rule);
  await change(appHome, (all) => all.set(hook_id, { sha256, approved_at: nowUtc, manifest }));
}

/** The owner takes the yes back. Runs that go on notice it before their next hook. */
export async function withdrawHook(appHome: string, hookId: string): Promise<void> {
  if ((await stampOf(appHome)) !== "none") await change(appHome, (all) => all.delete(hookId));
  if (await hasRules(appHome)) await changeRules(appHome, hookId, null);
}

async function hasRules(appHome: string): Promise<boolean> {
  return (await readOwned(rulesPath(appHome), MAX_BYTES, "ERR_HOOK_RULE")) !== null;
}
