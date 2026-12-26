/**
 * The leases of the lasting program, in the kernel (plan §6.1 line 253). `daemon` is held by the one program of a home for as long as its
 * connection lives, so a SIGKILL or a kernel that ends frees it without any cleanup. `daemon-stop` is how a stop reaches the program: the
 * program looks at it, and the stop holds it. No file and no process number decides anything.
 */
import { randomUUID } from "node:crypto";
import { type KernelClient, KernelError } from "@harness/protocol";

export const HOME_LOCK = "daemon";
export const STOP_LOCK = "daemon-stop";
/**
 * The looks take this lock first, one at a time, so that a look never reads the moment of another look as a holder (plan part H, point 2).
 * Its name sorts before HOME_LOCK: the kernel takes locks only in order, so a look takes this one before the lease.
 */
export const LOOK_LOCK = "a-daemon-looks";
const LOOK_WAIT_MS = 10_000;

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

/**
 * Whether somebody holds the lock. A look first takes the look lock, so that the looks come one after another, and then it takes the lock
 * itself and gives it back at once, when it was free. Each look has an owner of its own, so no look can end the lease of another.
 */
export async function isHeld(kernel: KernelClient, name: string): Promise<boolean> {
  const look = `${name}-look-${randomUUID()}`;
  if (!(await takeLock(kernel, LOOK_LOCK, look, LOOK_WAIT_MS))) {
    throw new Error(`the looks at the lasting program are busy for ${LOOK_WAIT_MS} ms`);
  }
  try {
    const free = await takeLock(kernel, name, look);
    if (free) await freeLock(kernel, name, look);
    return !free;
  } finally {
    await freeLock(kernel, LOOK_LOCK, look);
  }
}
