/**
 * The network probe for --blocked-network (plan §13). It runs inside the sandbox: an outside address must
 * be refused, and a loopback address must still work. Without the loopback check, a sandbox that blocks
 * everything would look like a pass.
 */
import net from "node:net";
import { TestkitError } from "../errors.ts";

export interface NetworkProbe {
  external: string;
  loopback: string;
  passed: boolean;
}

/** One connection: `connected`, `timeout` or the error code of the system. */
export type Dial = (host: string, port: number, timeoutMs: number) => Promise<string>;

/**
 * The answer of each sandbox to a connection that would leave. Only this answer counts as blocked: an
 * open network may also give an error or no answer at all.
 */
const REFUSALS: Readonly<Record<string, string>> = {
  "macos-sandbox-exec": "EPERM",
  "linux-unshare-net": "ENETUNREACH",
  "linux-bwrap": "ENETUNREACH",
};

// TEST-NET-1 (RFC 5737) belongs to nobody, so the probe disturbs nobody when there is no sandbox. An
// open network gives no answer for it. That is a timeout, and a timeout does not count as blocked.
const EXTERNAL = { host: "192.0.2.1", port: 443 };
const TIMEOUT_MS = 2000;

export function dial(host: string, port: number, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const end = (answer: string): void => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(timeoutMs, () => end("timeout"));
    socket.once("connect", () => end("connected"));
    socket.once("error", (error: NodeJS.ErrnoException) => end(error.code ?? "error"));
  });
}

async function probeLoopback(connect: Dial): Promise<string> {
  const server = net.createServer((socket) => socket.end());
  const failure = await new Promise<string | null>((resolve) => {
    server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
    server.listen(0, "127.0.0.1", () => resolve(null));
  });
  if (failure !== null) return failure;
  const port = (server.address() as net.AddressInfo).port;
  const answer = await connect("127.0.0.1", port, TIMEOUT_MS);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return answer;
}

/** Without a named sandbox the outside is not tried at all, and the probe does not pass. */
export async function probeNetwork(
  sandbox: string | null,
  connect: Dial = dial,
): Promise<NetworkProbe> {
  const refusal = sandbox === null ? null : REFUSALS[sandbox];
  if (refusal === undefined)
    throw new TestkitError("ERR_DEMO_SANDBOX", `there is no sandbox named ${sandbox}`);
  const outside = refusal === null ? null : await connect(EXTERNAL.host, EXTERNAL.port, TIMEOUT_MS);
  const loopback = await probeLoopback(connect);
  const blocked = outside !== null && outside === refusal;
  return {
    external:
      outside === null ? "not tried" : `${blocked ? "blocked" : "not blocked"} (${outside})`,
    loopback: loopback === "connected" ? "reachable" : `not reachable (${loopback})`,
    passed: blocked && loopback === "connected",
  };
}
