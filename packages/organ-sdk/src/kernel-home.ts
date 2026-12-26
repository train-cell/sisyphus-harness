/**
 * A kernel of the kit's own. Each check starts a kernel in a new home inside its scratch folder, stops it when the check is over, and
 * removes the home. The home of the owner is never read or written, so a check of a stranger's plugin leaves no rule behind, and its
 * secrets lie in an encrypted file of that home and never in the keychain of the owner. The kernel holds a pipe of this program, so it
 * stops by itself when this program is gone, however that happens.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensureKernel, KernelClient } from "@harness/protocol";

/** How long the kit waits for its kernel to start and to stop, in milliseconds. A busy computer needs some of it. */
const DEADLINE_MS = 60_000;
const LOOK_MS = 25;

/** The kernels that this program has started and that still run. */
const running = new Set<ChildProcess>();

/**
 * Runs `body` with a client of a kernel in `home`, then stops the kernel. The caller makes `home` and passes its real path. The home
 * must be short: the socket lives at home/run/kernel.sock and the system allows about 100 bytes for the whole path.
 */
export async function withKernel<T>(
  home: string,
  binary: string | undefined,
  body: (client: KernelClient, home: string) => Promise<T>,
): Promise<T> {
  mkdirSync(join(home, "config"), { recursive: true, mode: 0o700 });
  const passphrase = join(dirname(home), "passphrase");
  writeFileSync(passphrase, randomBytes(32).toString("hex"), { mode: 0o600 });
  const own = ["--secret-store", "vault", "--vault-passphrase-file", passphrase];
  try {
    await ensureKernel({
      appHome: home,
      ...(binary === undefined ? {} : { binary }),
      idleExitSeconds: 600,
      deadlineMs: DEADLINE_MS,
      spawn: (program, args) => started(program, [...args, ...own, "--stop-when-stdin-closes"]),
    });
    const client = await KernelClient.connect({ appHome: home, as: "system" });
    try {
      return await body(client, home);
    } finally {
      client.close();
    }
  } finally {
    await stopKernels();
  }
}

/** It leads a group of its own: whoever ends the group of the kit lets the kernel end its commands first. */
function started(program: string, args: readonly string[]): ChildProcess {
  const child = spawn(program, args, { stdio: ["pipe", "ignore", "ignore"], detached: true });
  running.add(child);
  child.once("exit", () => running.delete(child));
  // One that cannot be started never answers, and that is told where it is waited for.
  child.once("error", () => running.delete(child));
  return child;
}

/** Stops every kernel that this program has started, and waits until each has ended with the commands that it had started. */
export async function stopKernels(): Promise<void> {
  for (const child of running) child.stdin?.end();
  const until = Date.now() + DEADLINE_MS;
  while (running.size > 0) {
    if (Date.now() > until)
      throw new Error(`the kernel of the check did not stop within ${DEADLINE_MS / 1000} seconds`);
    await new Promise((done) => setTimeout(done, LOOK_MS));
  }
}
