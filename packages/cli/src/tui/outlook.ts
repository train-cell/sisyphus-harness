/** What is around the conversation: the files say it at once, the kernel a little later, and what works elsewhere is looked at again. */
import type { Io } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import { hookFolders, hookFoldersLive } from "../work/hook-places.ts";
import type { Choices } from "./choices.ts";
import { type Facts, type FileFacts, fileFacts, hookCount, kernelFacts } from "./facts.ts";
import { onceMore } from "./once-more.ts";

const LOOK_AGAIN_MS = 3_000;

export interface OutlookOptions {
  readonly io: Pick<Io, "env" | "cwd">;
  readonly kernel: KernelDoor;
  readonly choices: Choices;
  readonly onChange: () => void;
  /** A task on the screen says itself what it does. */
  readonly isBusy: () => boolean;
}

export class Outlook {
  facts: Facts | null = null;
  readonly #options: OutlookOptions;
  #again: NodeJS.Timeout | undefined;
  /** Whatever asked the kernel after the end would open its connection again and keep the program. */
  #isClosed = false;

  constructor(options: OutlookOptions) {
    this.#options = options;
  }

  /** Reads again what the files say. */
  async look(): Promise<void> {
    const { io, kernel, choices } = this.#options;
    const { folder, model } = choices;
    // The owner's hook folders are read at once; the live ones are counted when the kernel is asked (see askKernel).
    this.#set(
      await onceMore(() =>
        fileFacts(io, kernel.appHome, { folder, model }, hookFolders(kernel.appHome)),
      ),
    );
  }

  #set(files: FileFacts): void {
    const before = this.facts?.kernel ?? null;
    const kernel = files.model === null ? null : (before ?? "asking");
    this.#options.choices.usualPreference = files.preference;
    const { mode, scope, caps, isBackground } = this.#options.choices;
    this.facts = { ...files, mode, scope, caps, isBackground, kernel };
    this.#options.onChange();
  }

  /**
   * Asks the kernel, and counts the hooks that the store has live, now that the kernel has written them. The desk asks after each look, so a look
   * is where the count is made; the look that comes by itself (see #askAgain) asks the kernel only.
   */
  async askKernel(): Promise<void> {
    await this.#ask(true);
  }

  /** The kernel is asked again for what waits elsewhere, as the timer does; the live hooks counted at the last look are kept. */
  async refreshKernel(): Promise<void> {
    await this.#ask(false);
  }

  /** The kernel is asked only when there is a model, because without one nothing can begin. */
  async #ask(isLook: boolean): Promise<void> {
    clearTimeout(this.#again);
    const { project, model } = this.facts ?? {};
    if (model == null || this.#isClosed) return;
    const door = this.#options.kernel;
    const given = { projectId: project?.ref.project_id ?? null, modelId: model.info.id };
    let kernel: Facts["kernel"];
    let hooks: Facts["hooks"] | null = null;
    try {
      kernel = await kernelFacts(door, given);
      if (isLook && this.facts !== null) {
        const folders = await hookFoldersLive(door, door.appHome);
        hooks = await hookCount(door.appHome, folders);
      }
    } catch (error) {
      // Whatever goes wrong here is the kernel that is gone, as the other lines say: the screen shows it, and the look that comes next asks again.
      kernel = error instanceof Error ? error : new Error(String(error));
      // A task that works here has the same connections. It finds out itself when they are gone.
      if (!this.#options.isBusy()) await door.close();
    }
    if (this.facts !== null)
      this.facts = { ...this.facts, kernel, ...(hooks === null ? {} : { hooks }) };
    this.#options.onChange();
    this.#askAgain(kernel);
  }

  /** What works or waits elsewhere goes on without this screen, so as long as there is such a thing it is asked for again. */
  #askAgain(kernel: Facts["kernel"]): void {
    if (this.#isClosed || kernel === null || kernel === "asking" || kernel instanceof Error) return;
    if (kernel.open.length + kernel.questions.length === 0) return;
    this.#again = setTimeout(() => {
      if (!this.#options.isBusy()) void this.refreshKernel();
    }, LOOK_AGAIN_MS);
  }

  close(): void {
    this.#isClosed = true;
    clearTimeout(this.#again);
  }
}
