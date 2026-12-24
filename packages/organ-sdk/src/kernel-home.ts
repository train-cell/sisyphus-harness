/**
 * A kernel of the kit's own. Each check starts a kernel in a new home inside its scratch folder, stops it when the check is over, and
 * removes the home. The home of the owner is never read or written, so a check of a stranger's plugin leaves no rule behind.
 */
import { mkdirSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { ensureKernel, KernelClient } from "@harness/protocol";

/** How long the kit waits for the kernel to stop accepting connections, in milliseconds. */
const STOP_DEADLINE_MS = 10_000;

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
  await ensureKernel({
    appHome: home,
    ...(binary === undefined ? {} : { binary }),
    idleExitSeconds: 600,
  });
  const client = await KernelClient.connect({ appHome: home, as: "system" });
  try {
    return await body(client, home);
  } finally {
    try {
      await client.call("kernel.shutdown", {});
    } catch {
      // intentionally ignored: a kernel that is already stopping does not answer, and it is waited for below
    }
    client.close();
    await waitUntilStopped(join(home, "run", "kernel.sock"));
  }
}

/** True when the socket accepts a connection. Nothing is sent, so the kernel's counters do not move. */
function accepts(socketPath: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(socketPath);
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });
}

async function waitUntilStopped(socketPath: string): Promise<void> {
  const until = Date.now() + STOP_DEADLINE_MS;
  while (await accepts(socketPath)) {
    if (Date.now() > until)
      throw new Error("the kernel of the check did not stop within 10 seconds");
    await new Promise((done) => setTimeout(done, 25));
  }
}
