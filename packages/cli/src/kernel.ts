/** The door to the kernel: it is found or started when a command needs it, and each kind of connection is opened once. */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND, ensureKernel, KernelClient } from "@harness/protocol";
import { NotAvailable, UsageError } from "./errors.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** `$APP_HOME`, or the folder of the product in the home folder. */
export function appHomeOf(env: Env): string {
  const given = env.APP_HOME;
  if (given === undefined || given === "") return join(env.HOME ?? homedir(), BRAND.homeDir);
  if (!isAbsolute(given)) throw new UsageError("APP_HOME must be a whole path from the root");
  return resolve(given);
}

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");
/** Beside the program when it is installed, in the build folders of a checkout otherwise. */
const PLACES = [
  "bin/harness-kernel",
  "target/release/harness-kernel",
  ".cache/target/release/harness-kernel",
  ".cache/target/debug/harness-kernel",
];

export function kernelBinary(env: Env): string | null {
  const given = env.HARNESS_KERNEL_BIN;
  if (given !== undefined && given !== "") return existsSync(given) ? given : null;
  return PLACES.map((place) => join(ROOT, place)).find(existsSync) ?? null;
}

export class KernelDoor {
  readonly appHome: string;
  readonly #env: Env;
  readonly #open = new Map<"owner" | "system", Promise<KernelClient>>();

  constructor(env: Env) {
    this.#env = env;
    this.appHome = appHomeOf(env);
  }

  /** Whether anything was ever kept here. A command that only looks does not begin a home. */
  get hasHome(): boolean {
    return existsSync(join(this.appHome, "state"));
  }

  /** Speaks for the person: decisions, limits, what may be seen. */
  owner(): Promise<KernelClient> {
    return this.#connection("owner");
  }

  /** Speaks for the program: sessions and runs. */
  system(): Promise<KernelClient> {
    return this.#connection("system");
  }

  /** Finds the kernel, or starts it again. The connections of this door find the new one by themselves. */
  async wake(): Promise<void> {
    await ensureKernel({ appHome: this.appHome, binary: this.#binary() });
  }

  async close(): Promise<void> {
    for (const opened of this.#open.values()) {
      // intentionally ignored: whoever asked for this connection has got its error
      (await opened.catch(() => null))?.close();
    }
    this.#open.clear();
  }

  #connection(as: "owner" | "system"): Promise<KernelClient> {
    const known = this.#open.get(as);
    if (known !== undefined) return known;
    const open = this.#connect(as);
    this.#open.set(as, open);
    // One that could not be opened, for example at a full kernel, is asked for anew the next time.
    open.catch(() => {
      if (this.#open.get(as) === open) this.#open.delete(as);
    });
    return open;
  }

  async #connect(as: "owner" | "system"): Promise<KernelClient> {
    await this.wake();
    return KernelClient.connect({ appHome: this.appHome, as });
  }

  #binary(): string {
    const binary = kernelBinary(this.#env);
    if (binary === null) {
      throw new NotAvailable(
        `the kernel is not there. In a checkout build it with: cargo build --release -p harness-kernel. ${BRAND.command} doctor says more`,
      );
    }
    return binary;
  }
}

/** The kernel for one thing at a time, with a door of its own each time: one that was kept would not survive another kernel. */
export const kernelFor =
  (env: Env) =>
  async <T>(act: (kernel: KernelDoor) => Promise<T>): Promise<T> => {
    const kernel = new KernelDoor(env);
    try {
      return await act(kernel);
    } finally {
      await kernel.close();
    }
  };
