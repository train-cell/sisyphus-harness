/**
 * A real kernel in a home of its own, for the tests of the gateway layer. Nothing of the kernel is replaced (plan §19.5). The
 * kernel stops when this program ends, and `close` removes the home.
 */
import { readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { KernelClient } from "@harness/protocol";
import {
  killKernel,
  type RunningKernel,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { kernelHome } from "../../../runtime/test/support/kernel-run.ts";

export interface TestHome {
  /** The app home of the kernel. */
  readonly home: string;
  /** A client with the system principal, which the gateway layer uses. Renewed by `crashAndRestart`. */
  system: KernelClient;
  /** A client with the owner principal. Renewed by `crashAndRestart`. */
  owner: KernelClient;
  /** Kills the kernel with SIGKILL, as a crash would, and starts it again on the same home. */
  crashAndRestart(): Promise<void>;
  /** Stops the kernel with SIGKILL and removes the home. */
  close(): Promise<void>;
}

/** With `keepsSecrets` the kernel has its key again after a restart, as the real program does. Without it a new kernel believes no old mark. */
export async function openHome({ keepsSecrets = false } = {}): Promise<TestHome> {
  const at = await kernelHome({ keepsSecrets });
  let kernel: RunningKernel = at.kernel;
  const state = { system: at.system, owner: at.owner };
  const home: TestHome = {
    home: at.home,
    get system() {
      return state.system;
    },
    set system(client: KernelClient) {
      state.system = client;
    },
    get owner() {
      return state.owner;
    },
    set owner(client: KernelClient) {
      state.owner = client;
    },
    async crashAndRestart() {
      state.system.close();
      state.owner.close();
      await killKernel(kernel);
      kernel = await startKernel(at.home);
      state.system = await KernelClient.connect({ appHome: at.home, as: "system" });
      state.owner = await KernelClient.connect({ appHome: at.home, as: "owner" });
    },
    async close() {
      state.system.close();
      state.owner.close();
      await killKernel(kernel);
      await rm(dirname(at.home), { recursive: true, force: true });
    },
  };
  return home;
}

/** The content that the kernel keeps in files, for example an answer that was too large for one line. */
export const contentFiles = (home: string): string[] =>
  readdirSync(join(home, "store", "blobs")).filter((name) => /^[0-9a-f]{64}$/.test(name));

/** Every row of the outbox as the file of the kernel has it, closed ones too. Read only. */
export function outboxRows(home: string): string[] {
  const ledger = new DatabaseSync(join(home, "state", "ledger.sqlite"), { readOnly: true });
  try {
    const rows = ledger
      .prepare(
        "SELECT target, idempotency_key, payload_json, status FROM durable_outbox ORDER BY rowid",
      )
      .all();
    return rows.map((row) => JSON.stringify(Object.values(row)).replaceAll('\\"', '"'));
  } finally {
    ledger.close();
  }
}
