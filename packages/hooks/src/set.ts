/**
 * The hooks of one run. They are read once, when the run begins, and what was read is what runs until its end. Only one thing
 * reaches a run that goes on: the owner takes an approval back (plan §12: "A disabled permission is withdrawn at once").
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { compareCodePoints } from "@harness/protocol";
import { type Approval, readApprovals, stampOf } from "./approvals.ts";
import { codeOf, HookError, isMissing, messageOf } from "./errors.ts";
import { type HookEvent, type HookManifest, isAboutTools } from "./events.ts";
import { fitsTool } from "./pattern.ts";
import { systemNode, wordsOf } from "./program.ts";
import { type HookSource, readHook } from "./source.ts";

/** An approved hook. Without words it does not run, and the problem says why. */
export interface ActiveHook {
  readonly manifest: HookManifest;
  readonly words: readonly string[] | null;
  readonly problem: string | null;
}

/** One line of a list for the owner. */
export interface ListedHook {
  readonly hook_id: string;
  /** `off`: never approved. `ready`: runs. `blocked`: approved, and something is wrong now. `broken`: cannot be approved. */
  readonly state: "off" | "ready" | "blocked" | "broken";
  readonly source: HookSource | null;
  readonly problem: string | null;
}

export interface HookPlaces {
  readonly appHome: string;
  /** Folders with one folder for each hook: those of the product, then those of the user. */
  readonly folders: readonly string[];
  readonly node?: () => string;
}

type Found = { readonly source: HookSource } | { readonly problem: string };

export class HookSet {
  readonly #appHome: string;
  readonly #hooks: readonly ActiveHook[];
  #stamp: string;
  #approved: ReadonlySet<string>;

  private constructor(appHome: string, hooks: readonly ActiveHook[], stamp: string) {
    this.#appHome = appHome;
    this.#hooks = hooks;
    this.#stamp = stamp;
    this.#approved = new Set(hooks.map(({ manifest }) => manifest.hook_id));
  }

  static async open(places: HookPlaces): Promise<HookSet> {
    const stamp = await stampOf(places.appHome);
    const approvals = await readApprovals(places.appHome);
    const found = approvals.size === 0 ? new Map<string, Found>() : await findHooks(places.folders);
    const hooks = [...approvals.values()].map((approval) =>
      activate(approval, found.get(approval.manifest.hook_id), places.node ?? systemNode),
    );
    return new HookSet(places.appHome, hooks.sort(inOrder), stamp);
  }

  /** Every approved hook, in the order in which they run. */
  get hooks(): readonly ActiveHook[] {
    return this.#hooks;
  }

  /** The hooks for one event, in order: the priority, then the ID. */
  async of(event: HookEvent, tool?: string): Promise<readonly ActiveHook[]> {
    await this.#look();
    return this.#hooks.filter(({ manifest }) => {
      if (manifest.event !== event || !this.#approved.has(manifest.hook_id)) return false;
      return !isAboutTools(event) || fitsTool(manifest.tool_pattern, tool ?? "");
    });
  }

  /** A file that cannot be read now takes nothing back: only the owner does. */
  async #look(): Promise<void> {
    const stamp = await stampOf(this.#appHome);
    if (stamp === this.#stamp) return;
    try {
      const now = await readApprovals(this.#appHome);
      // Once taken back stays taken back for this run, also when the hook is approved again.
      this.#approved = new Set([...this.#approved].filter((id) => now.has(id)));
      this.#stamp = stamp;
    } catch {
      // intentionally ignored: the hooks stay as they are, and the next look tries again
    }
  }
}

function inOrder({ manifest: a }: ActiveHook, { manifest: b }: ActiveHook): number {
  return a.priority - b.priority || compareCodePoints(a.hook_id, b.hook_id);
}

function activate(approval: Approval, found: Found | undefined, node: () => string): ActiveHook {
  const { manifest, sha256, approved_at } = approval;
  const blocked = (problem: string): ActiveHook => ({ manifest, words: null, problem });
  if (found === undefined) return blocked("its folder is missing");
  if ("problem" in found) return blocked(found.problem);
  if (found.source.sha256 !== sha256) {
    return blocked(`its files have changed since the owner approved them on ${approved_at}`);
  }
  try {
    return { manifest, words: wordsOf(found.source, node), problem: null };
  } catch (error) {
    return blocked(messageOf(error));
  }
}

/** Every hook in the folders, by its ID. Two with the same ID are both unusable, because nobody can say which one is meant. */
async function findHooks(folders: readonly string[]): Promise<Map<string, Found>> {
  const found = new Map<string, Found>();
  for (const folder of folders) {
    for (const name of await namesIn(folder)) {
      const problem = `two folders have a hook with the ID ${name}`;
      found.set(name, found.has(name) ? { problem } : await look(join(folder, name)));
    }
  }
  return found;
}

async function look(folder: string): Promise<Found> {
  try {
    return { source: await readHook(folder) };
  } catch (error) {
    return { problem: `${codeOf(error)}: ${messageOf(error)}` };
  }
}

async function namesIn(folder: string): Promise<string[]> {
  try {
    const entries = await readdir(folder, { withFileTypes: true });
    // A link counts too: it is looked at, and then it says what is wrong with it.
    return entries.filter((entry) => !entry.isFile()).map((entry) => entry.name);
  } catch (error) {
    if (isMissing(error)) return [];
    throw new HookError("ERR_HOOK_FOLDER", "a folder with hooks cannot be read");
  }
}

/** All hooks for a surface of the owner: what is there, what runs, and what is wrong. */
export async function listHooks({ appHome, folders, node }: HookPlaces): Promise<ListedHook[]> {
  const approvals = await readApprovals(appHome);
  const found = await findHooks(folders);
  const ids = new Set([...found.keys(), ...approvals.keys()]);
  return [...ids].sort(compareCodePoints).map((hook_id) => {
    const approval = approvals.get(hook_id);
    const one = found.get(hook_id);
    const source = one !== undefined && "source" in one ? one.source : null;
    if (approval === undefined) {
      const problem = one !== undefined && "problem" in one ? one.problem : null;
      return { hook_id, state: problem === null ? "off" : "broken", source, problem };
    }
    const { problem } = activate(approval, one, node ?? systemNode);
    return { hook_id, state: problem === null ? "ready" : "blocked", source, problem };
  });
}
