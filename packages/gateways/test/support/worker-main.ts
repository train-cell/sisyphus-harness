/**
 * The outbox worker as its own process, so that a test can end it with SIGKILL at a named point (plan §19.5). It is started by the
 * tests and holds no state of its own: everything is in the kernel and at the channel. Its settings come from the environment.
 */
import { SystemClock } from "@harness/cron";
import { KernelClient } from "@harness/protocol";
import { defineFaultPoint, faultPoint } from "@harness/testkit";
import { MockTransport } from "../../src/core/mock-transport.ts";
import { OutboxWorker } from "../../src/core/worker.ts";

const POINTS: Readonly<Record<string, string>> = {
  "gateway.send.before-lookup": "a reply is read, and nothing has been asked of the channel yet",
  "gateway.send.before-send": "the channel said a part is absent, and the part is not sent yet",
  "gateway.send.after-send": "the channel has answered a send, and the answer is not written yet",
  "gateway.send.before-ack": "every part is at the channel, and the reply is not acknowledged yet",
};
for (const [name, description] of Object.entries(POINTS)) defineFaultPoint(name, description);

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

const kernel = await KernelClient.connect({ appHome: required("GW_APP_HOME"), as: "system" });
const transport = new MockTransport({
  url: required("GW_CHANNEL_URL"),
  timeoutMs: Number(process.env.GW_TIMEOUT_MS ?? "2000"),
  pollMs: 50,
});
const worker = new OutboxWorker({
  kernel,
  transport,
  channel: "mock",
  owner: required("GW_OWNER"),
  clock: new SystemClock(),
  at: (point) => faultPoint(point),
});
await worker.takeLease();
const report = await worker.drain();
process.stdout.write(`${JSON.stringify(report)}\n`);
kernel.close();
await transport.close();
