/**
 * The hooks of one run. They are read once, when the run begins, and what was read is what runs until its end. Only the owner
 * reaches a run that goes on. An approval that is taken back ends the hook (plan §12: "A disabled permission is withdrawn at
 * once"). An approval of another version blocks it, because the kernel has the rule for the new text only.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { compareCodePoints } from "@harness/protocol";
import { type Approval, readApprovals, stampOf } from "./approvals.ts";
import { codeOf, HookError, isMissing, messageOf } from "./errors.ts";
import { type HookEvent, type HookManifest, isAboutTools, isSecurity } from "./events.ts";
import { fitsTool } from "./pattern.ts";
import { systemNode, wordsOf } from "./program.ts";
import { fileIn, type HookSource, readHook } from "./source.ts";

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
  /** The folder in which the hooks of a run are started. */
  readonly projectRoot?: string;
  /** Only the hooks that can say no. For a run that nobody has asked for, of which no other program has to hear. */
  readonly guardsOnly?: boolean;
  readonly node?: () => string;
}

type Found = { readonly source: HookSource } | { readonly problem: string };

export class HookSet {
  readonly #places: HookPlaces;
  /** What was approved when the run began, by hook ID. */
  readonly #first: ReadonlyMap<string, Approval>;
  #hooks: readonly ActiveHook[];
  #stamp: string;

  private constructor(
    places: HookPlaces,
    first: ReadonlyMap<string, Approval>,
    hooks: readonly ActiveHook[],
    stamp: string,
  ) {
    this.#places = places;
    this.#first = first;
    this.#hooks = hooks;
    this.#stamp = stamp;
  }

  static async open(places: HookPlaces): Promise<HookSet> {
    const stamp = await stampOf(places.appHome);
    const approvals = await readApprovals(places.appHome);
    const found = approvals.size === 0 ? new Map<string, Found>() : await findHooks(places.folders);
    const wanted = [...approvals.values()].filter(
      ({ manifest }) => places.guardsOnly !== true || isSecurity(manifest),
    );
    const read = wanted.map((approval) =>
      activate(approval, found.get(approval.manifest.hook_id), places.node ?? systemNode),
    );
    const hooks = await Promise.all(read.map((hook) => withoutFiles(hook, places.projectRoot)));
    return new HookSet(places, approvals, hooks.sort(inOrder), stamp);
  }

  /** Every approved hook, in the order in which they run. */
  get hooks(): readonly ActiveHook[] {
    return this.#hooks;
  }

  /** The hooks for one event, in order: the priority, then the ID. */
  async of(event: HookEvent, tool?: string): Promise<readonly ActiveHook[]> {
    await this.#look();
    const hooks = this.#hooks.filter(({ manifest }) => {
      if (manifest.event !== event) return false;
      return !isAboutTools(event) || fitsTool(manifest.tool_pattern, tool ?? "");
    });
    // The run can have written the file since the last time.
    return Promise.all(hooks.map((hook) => withoutFiles(hook, this.#places.projectRoot)));
  }

  /** A file that cannot be read now takes nothing back: only the owner does. */
  async #look(): Promise<void> {
    const { appHome } = this.#places;
    const stamp = await stampOf(appHome);
    if (stamp === this.#stamp) return;
    try {
      const now = await readApprovals(appHome);
      // Once taken back or replaced stays so for this run, also when the first version is approved again.
      this.#hooks = this.#hooks.flatMap((hook) => {
        const { hook_id } = hook.manifest;
        const approval = now.get(hook_id);
        if (approval === undefined) return [];
        if (approval.sha256 === this.#first.get(hook_id)?.sha256) return [hook];
        const problem =
          "the owner has approved another version of it since this run began, so start a new run";
        return [{ manifest: hook.manifest, words: null, problem }];
      });
      this.#stamp = stamp;
    } catch {
      // intentionally ignored: the hooks stay as they are, and the next look tries again
    }
  }
}

/** A script is pinned by its text. A program of the system is only what was approved as long as it reads no file of the project. */
async function withoutFiles(hook: ActiveHook, root: string | undefined): Promise<ActiveHook> {
  const { manifest, words } = hook;
  if (words === null || root === undefined || manifest.command[0] === "node") return hook;
  const file = await fileIn(words, root);
  if (file === null) return hook;
  const problem = `${file} is a file that no approval pins, so a run could change what the hook does`;
  return { manifest, words: null, problem };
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
