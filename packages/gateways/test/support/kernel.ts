/**
 * A real kernel in a home of its own, for the tests of the gateway layer. Nothing of the kernel is replaced (plan §19.5). The
 * kernel stops when this program ends, and `close` removes the home.
 */
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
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

export async function openHome(): Promise<TestHome> {
  const at = await kernelHome();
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
