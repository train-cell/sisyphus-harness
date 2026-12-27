/**
 * The leases of the lasting program, in the kernel (plan §6.1 line 253). `daemon` is held by the one program of a home for as long as its
 * connection lives, so a SIGKILL or a kernel that ends frees it without any cleanup. `daemon-stop` is how a stop reaches the program: the
 * program looks at it, and the stop holds it. No file and no process number decides anything. A look asks the kernel who holds a lock and
 * takes nothing, so it can never be in the way of a program that starts.
 */
import { type KernelClient, KernelError, type MethodResults } from "@harness/protocol";

export const HOME_LOCK = "daemon";
export const STOP_LOCK = "daemon-stop";

const locksOf = (name: string) => [{ kind: "resource" as const, name }];

/** Takes the lock when nobody holds it, or once it is free within `waitMs`. True when it is ours now. */
export async function takeLock(
  kernel: KernelClient,
  name: string,
  owner: string,
  waitMs = 0,
): Promise<boolean> {
  try {
    await kernel.call("guards.acquire_lock", { locks: locksOf(name), owner, wait_ms: waitMs });
    return true;
  } catch (error) {
    if (error instanceof KernelError && error.code === "ERR_LOCKED") return false;
    throw error;
  }
}

export async function freeLock(kernel: KernelClient, name: string, owner: string): Promise<void> {
  await kernel.call("guards.release_lock", { locks: locksOf(name), owner });
}

/** Who holds the lock and since when, or null. */
export type Holder = MethodResults["guards.lock_holder"]["holder"];

export const holderOf = async (kernel: KernelClient, name: string): Promise<Holder> =>
  (await kernel.call("guards.lock_holder", { kind: "resource", name })).holder;

export const isHeld = async (kernel: KernelClient, name: string): Promise<boolean> =>
  (await holderOf(kernel, name)) !== null;
