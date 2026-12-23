/**
 * A way to the kernel that a test can cut and mend: an app home whose socket passes everything on to the real one. So a
 * worker loses the kernel although both live.
 */
import { copyFile, mkdir } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { makeHome } from "../../../protocol/test/client/support/real-kernel.ts";

export interface KernelProxy {
  readonly home: string;
  cut(): Promise<void>;
  mend(): Promise<void>;
  /** The kernel gets every call of this method, and the connection that asked hears nothing more. */
  keepAnswersTo(method: string): void;
}

export async function proxyTo(realHome: string): Promise<KernelProxy> {
  const home = await makeHome();
  await mkdir(join(home, "run"), { recursive: true, mode: 0o700 });
  await copyFile(join(realHome, "run", "system.token"), join(home, "run", "system.token"));
  const path = join(home, "run", "kernel.sock");
  const sockets = new Set<Socket>();
  let server: Server | null = null;
  let kept: string | null = null;
  const mend = async () => {
    server = createServer((near) => {
      const far = connect(join(realHome, "run", "kernel.sock"));
      for (const [socket, other] of [
        [near, far],
        [far, near],
      ] as const) {
        sockets.add(socket);
        // A cut is an error for one side and an end for the other. Both sides then close.
        socket.on("error", () => other.destroy());
        socket.on("close", () => {
          sockets.delete(socket);
          other.destroy();
        });
        socket.pipe(other);
      }
      near.on("data", (sent) => {
        if (kept !== null && sent.includes(`"${kept}"`)) far.unpipe(near).resume();
      });
    });
    await new Promise<void>((done) => server?.listen(path, done));
  };
  const cut = async () => {
    const closed = new Promise((done) => server?.close(done));
    for (const socket of sockets) socket.destroy();
    await closed;
  };
  await mend();
  const keepAnswersTo = (method: string) => {
    kept = method;
  };
  return { home, cut, mend, keepAnswersTo };
}
