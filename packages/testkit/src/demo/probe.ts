/**
 * The network probe for --blocked-network (plan §13). It runs inside the sandbox: an outside address must
 * be unreachable, and a loopback address must still work. Without the loopback check, a sandbox that
 * blocks everything would look like a pass.
 */
import net from "node:net";

export interface NetworkProbe {
  external: string;
  loopback: string;
  passed: boolean;
}

// A public address that answers when the network is open. TEST-NET addresses are unroutable, so they
// would look blocked with no sandbox at all and prove nothing.
const EXTERNAL = { host: "1.1.1.1", port: 443 };

function connectOnce(host: string, port: number, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      resolve("blocked (timeout)");
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve("reachable");
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      resolve(`blocked (${error.code ?? "error"})`);
    });
  });
}

export async function probeNetwork(): Promise<NetworkProbe> {
  const external = await connectOnce(EXTERNAL.host, EXTERNAL.port, 2000);
  const server = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const loopback = await connectOnce("127.0.0.1", port, 2000);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return { external, loopback, passed: external.startsWith("blocked") && loopback === "reachable" };
}
