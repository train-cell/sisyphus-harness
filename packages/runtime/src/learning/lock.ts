/** One learner after the other, also when they are in different programs: a lock in the kernel around one piece of work. */
import { randomUUID } from "node:crypto";
import type { KernelClient } from "@harness/protocol";
import { codeOf } from "../errors.ts";

/** Around everything that reads the store and then writes a candidate. The kernel wants locks in their order, so it comes after `learning.…`. */
export const STORE_LOCK = "store.learning";
/** How long one learner waits for another one, and how often it asks. */
const LOCK_WAIT_MS = 60_000;
const LOCK_PAUSE_MS = 100;
const RELEASE_MS = 2_000;

interface Lock {
  readonly locks: { kind: "resource"; name: string }[];
  readonly owner: string;
}

/** Does the work while nobody else has this lock. */
export async function locked<T>(
  system: KernelClient,
  name: string,
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  const lock = {
    locks: [{ kind: "resource" as const, name }],
    owner: `learning-${randomUUID()}`,
  };
  await takeLock(system, lock, signal);
  try {
    return await work();
  } finally {
    // A proposal that stands is not unsaid by an answer that is lost here.
    const freed = system.call("guards.release_lock", lock, { deadlineMs: RELEASE_MS });
    await freed.catch(() => undefined); // intentionally ignored: the lock ends with the connection
  }
}

/**
 * Asks again and again, and does not let the kernel wait: everybody in this program uses the one connection, and a waiting
 * call would keep all others back. The lock ends with the connection, so a program that dies leaves none.
 */
async function takeLock(system: KernelClient, lock: Lock, signal: AbortSignal): Promise<void> {
  const until = performance.now() + LOCK_WAIT_MS;
  for (;;) {
    signal.throwIfAborted();
    try {
      await system.call("guards.acquire_lock", { ...lock, wait_ms: 0 });
      return;
    } catch (error) {
      if (codeOf(error) !== "ERR_LOCKED" || performance.now() > until) throw error;
    }
    await new Promise((done) => setTimeout(done, LOCK_PAUSE_MS));
  }
}
