/**
 * A way to the kernel that a test can cut and mend: an app home whose socket passes everything on to the real one. So a
 * worker loses the kernel although both live.
 */
import { copyFile, mkdir } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { Transform } from "node:stream";
import { makeHome } from "../../../protocol/test/client/support/real-kernel.ts";

export interface KernelProxy {
  readonly home: string;
  cut(): Promise<void>;
  mend(): Promise<void>;
  /** The kernel gets every call of this method, and the connection that asked hears nothing more. */
  keepAnswersTo(method: string): void;
  /**
   * The kernel gets this method by another name, which it does not know, as one of an earlier build would not know the method. The
   * two names are of one length, because each message says how long it is.
   */
  forgets(method: string, as: string): void;
  /** Every call of this method comes to the kernel so much later, as on a computer that has much to do. */
  delays(method: string, ms: number): void;
  /** The methods that were called through here, in their order. */
  readonly asked: string[];
}

export async function proxyTo(realHome: string): Promise<KernelProxy> {
  const home = await makeHome();
  await mkdir(join(home, "run"), { recursive: true, mode: 0o700 });
  await copyFile(join(realHome, "run", "system.token"), join(home, "run", "system.token"));
  const path = join(home, "run", "kernel.sock");
  const sockets = new Set<Socket>();
  let server: Server | null = null;
  let kept: string | null = null;
  let renamed: readonly [string, string] | null = null;
  let slow: readonly [string, number] | null = null;
  const heard: string[] = [];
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
      }
      far.pipe(near);
      const asked = new Transform({
        transform: (sent: Buffer, _encoding, done) => {
          const given = sent.toString("latin1");
          for (const [, method = ""] of given.matchAll(/"method":\s*"([^"]+)"/g))
            heard.push(method);
          const text = renamed === null ? given : given.replaceAll(...quoted(renamed));
          const wait = slow !== null && given.includes(`"${slow[0]}"`) ? slow[1] : 0;
          const passOn = () => done(null, Buffer.from(text, "latin1"));
          if (wait === 0) passOn();
          else setTimeout(passOn, wait);
        },
      });
      near.pipe(asked).pipe(far);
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
  const forgets = (method: string, as: string) => {
    if (method.length !== as.length) throw new Error("the two names have to be of one length");
    renamed = [method, as];
  };
  const delays = (method: string, ms: number) => {
    slow = [method, ms];
  };
  return { home, cut, mend, keepAnswersTo, forgets, delays, asked: heard };
}

const quoted = ([from, to]: readonly [string, string]) => [`"${from}"`, `"${to}"`] as const;
