/**
 * The outbox worker as its own process, so that a test can end it with SIGKILL at a named point (plan §19.5). It holds no state of its own:
 * everything is in the kernel and at the channel. It works until no reply waits, or until all that wait need the owner.
 */
import { SystemClock } from "@harness/cron";
import { KernelClient } from "@harness/protocol";
import { faultPoint } from "@harness/testkit";
import { Lease } from "../../src/core/lease.ts";
import { MockTransport } from "../../src/core/mock-transport.ts";
import { OutboxWorker } from "../../src/core/worker.ts";
import { definePoints, required } from "./points.ts";

definePoints();
const kernel = await KernelClient.connect({ appHome: required("GW_APP_HOME"), as: "system" });
const transport = new MockTransport({
  url: required("GW_CHANNEL_URL"),
  timeoutMs: 2_000,
  pollMs: 50,
  traits: { settle_ms: Number(process.env.GW_SETTLE_MS ?? "50") },
});
const lease = new Lease({ kernel, channel: "mock", owner: required("GW_OWNER") });
const worker = new OutboxWorker({
  kernel,
  transport,
  channel: "mock",
  lease,
  clock: new SystemClock(),
  at: (point) => faultPoint(point),
});
if ((await lease.take(30_000)) === null) throw new Error("the lease stayed with another program");
const total = { acked: 0, sent: 0, asked: 0 };
for (;;) {
  const pass = await worker.pass();
  total.acked += pass.acked;
  total.sent += pass.sent;
  total.asked += pass.asked;
  if (pass.waiting === 0 || total.asked > 0) break;
  await new Promise((done) => setTimeout(done, 20));
}
process.stdout.write(`${JSON.stringify(total)}\n`);
kernel.close();
await transport.close();
