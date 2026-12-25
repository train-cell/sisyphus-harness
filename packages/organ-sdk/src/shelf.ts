/**
 * Plugins in a kernel that already runs (plan §12). The shelf holds what is loaded now. A session takes what is there when it begins and keeps
 * it: a version that is loaded or taken away later counts from the next session on. Only a right that is withdrawn counts everywhere at
 * once, also in a program that runs.
 */
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { OrganError } from "./errors.ts";
import type { PermissionName } from "./kinds.ts";
import { layOut, type Plugin } from "./plugin.ts";
import { type PluginEnd, PluginRun } from "./run.ts";

export interface ShelfOptions {
  readonly client: KernelClient;
  /** The home of the kernel. */
  readonly appHome: string;
  /** A folder for the copies that run. It belongs to the caller, who removes it when no session is left. */
  readonly place: string;
}

export class PluginShelf {
  readonly #options: ShelfOptions;
  readonly #loaded = new Map<string, Plugin>();
  /** The rights that were withdrawn, by plugin. A new version does not bring them back. */
  readonly #withdrawn = new Map<string, ReadonlySet<PermissionName>>();
  readonly #sessions = new Set<PluginSession>();

  constructor(options: ShelfOptions) {
    this.#options = options;
  }

  /** Puts a plugin on the shelf, in the place of another version of it. Sessions that begin from now on have it. */
  load(plugin: Plugin): void {
    this.#loaded.set(plugin.manifest.organ_id, plugin);
  }

  /** Takes a plugin off the shelf. A session that has it keeps it: `withdraw` is what stops it there. */
  unload(organId: string): void {
    this.#loaded.delete(organId);
  }

  session(): PluginSession {
    const loaded = [...this.#loaded].map(([id, plugin]) =>
      without(plugin, this.#withdrawn.get(id) ?? new Set()),
    );
    const session = new PluginSession(this.#options, loaded, () => this.#sessions.delete(session));
    this.#sessions.add(session);
    return session;
  }

  /**
   * Takes a right away from a plugin in every session, and in every version of it that is loaded later. Waits until the programs that
   * had it have ended.
   */
  async withdraw(organId: string, right: PermissionName): Promise<void> {
    this.#withdrawn.set(organId, new Set([...(this.#withdrawn.get(organId) ?? []), right]));
    await Promise.all([...this.#sessions].map((session) => session.withdraw(organId, right)));
  }

  /** Ends a withdrawal. Sessions that begin from now on have the right again, when the plugin declares it. */
  giveBack(organId: string, right: PermissionName): void {
    const left = [...(this.#withdrawn.get(organId) ?? [])].filter((one) => one !== right);
    this.#withdrawn.set(organId, new Set(left));
  }
}

function without(plugin: Plugin, rights: ReadonlySet<PermissionName>): Plugin {
  const permissions = plugin.manifest.permissions.filter((one) => !rights.has(one.permission));
  return { ...plugin, manifest: { ...plugin.manifest, permissions } };
}

let count = 0;

/** What one session may start. Each plugin runs in a folder of this session, so two sessions never see each other's files. */
export class PluginSession {
  readonly #options: ShelfOptions;
  readonly #plugins = new Map<string, Plugin>();
  readonly #runs = new Map<string, Promise<PluginRun>>();
  readonly #closed = new AbortController();
  readonly #onClose: () => void;
  readonly #going = new Set<Promise<unknown>>();

  constructor(options: ShelfOptions, loaded: readonly Plugin[], onClose: () => void) {
    this.#options = options;
    this.#onClose = onClose;
    count += 1;
    for (const plugin of loaded) {
      const id = plugin.manifest.organ_id;
      // The bytes that were read are the ones that run, whatever has happened to the folder since.
      const folder = join(options.place, `${process.pid}-${count}`, id);
      layOut(plugin, folder);
      this.#plugins.set(id, { ...plugin, folder });
    }
  }

  /** The folder in which a plugin of this session runs. */
  folderOf(organId: string): string {
    return this.#pluginOf(organId).folder;
  }

  #pluginOf(organId: string): Plugin {
    const plugin = this.#plugins.get(organId);
    if (plugin !== undefined) return plugin;
    throw new OrganError("ERR_NOT_LOADED", `${organId} was not loaded when this session began`);
  }

  /** Runs the program of a plugin with one input, in the sandbox and with the rights that the plugin has now. */
  async call(
    organId: string,
    input: unknown,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<PluginEnd> {
    const closed = this.#closed.signal;
    closed.throwIfAborted();
    const stop = signal === undefined ? closed : AbortSignal.any([signal, closed]);
    const going = this.#runOf(organId).then((run) => run.call(input, timeoutMs, stop));
    this.#going.add(going);
    try {
      return await going;
    } finally {
      this.#going.delete(going);
      closed.throwIfAborted();
    }
  }

  async #runOf(organId: string): Promise<PluginRun> {
    const plugin = this.#pluginOf(organId);
    const { client, appHome } = this.#options;
    let run = this.#runs.get(organId);
    if (run === undefined) {
      run = PluginRun.open({ client, appHome, plugin, goal: `Τρέξε το ${organId}` });
      this.#runs.set(organId, run);
      // The next call tries again. This one hears of the failure.
      run.catch(() => this.#runs.delete(organId));
    }
    return run;
  }

  async withdraw(organId: string, right: PermissionName): Promise<void> {
    const plugin = this.#plugins.get(organId);
    if (plugin === undefined) return;
    this.#plugins.set(organId, without(plugin, new Set([right])));
    // intentionally ignored: a run that could not be opened has started nothing, and the call that wanted it has heard why.
    const run = await this.#runs.get(organId)?.catch(() => undefined);
    await run?.withdraw(right);
  }

  /** Ends what this session runs, and waits for it. */
  async close(): Promise<void> {
    this.#closed.abort(new OrganError("ERR_SESSION_CLOSED", "the session is closed"));
    await Promise.allSettled(this.#going);
    for (const run of await Promise.allSettled(this.#runs.values()))
      if (run.status === "fulfilled") run.value.close();
    this.#onClose();
  }
}
