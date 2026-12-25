/**
 * Keeps a kernel under a program that serves for days. A kernel ends by itself when no client was there for half an hour, a connection that
 * says nothing is closed long before that, and a kernel can crash.
 */
import type { Trouble } from "@harness/gateways";
import { messageOf } from "../cause.ts";
import type { KernelDoor } from "../kernel.ts";

const LOOK_EVERY_MS = 30_000;

export interface KernelKeeper {
  /** Something went wrong with the kernel, so it is looked for now and not at the next turn. */
  look(): void;
  /** Ends after the look that is running. */
  stop(): Promise<void>;
}

export function keepKernel(
  kernel: Pick<KernelDoor, "wake">,
  note: (trouble: Trouble) => void,
): KernelKeeper {
  let work: Promise<void> | null = null;
  const look = () => {
    work ??= kernel
      .wake()
      .catch((error: unknown) => {
        // The next look tries again. Until then each request says that nothing can be done now.
        note({ what: "not_ready", code: "ERR_KERNEL_START", detail: messageOf(error) });
      })
      .finally(() => {
        work = null;
      });
  };
  const timer = setInterval(look, LOOK_EVERY_MS).unref();
  return {
    look,
    stop: async () => {
      clearInterval(timer);
      await work;
    },
  };
}
