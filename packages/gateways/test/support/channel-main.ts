/**
 * A whole channel as its own process: messages come in, are answered and go out, until `GW_REPLIES` replies are at the channel. A test ends
 * it with SIGKILL at a named point and starts it again.
 */
import { SystemClock } from "@harness/cron";
import { KernelClient } from "@harness/protocol";
import { faultPoint } from "@harness/testkit";
import { Allowlist } from "../../src/core/allow.ts";
import { startChannel } from "../../src/core/channel.ts";
import { Gateway } from "../../src/core/gateway.ts";
import { Lease } from "../../src/core/lease.ts";
import { MockTransport } from "../../src/core/mock-transport.ts";
import { OutboxWorker } from "../../src/core/worker.ts";
import { PROJECTS, RULES, SESSION } from "./fixtures.ts";
import { definePoints, required } from "./points.ts";

definePoints();
const kernel = await KernelClient.connect({ appHome: required("GW_APP_HOME"), as: "system" });
const url = required("GW_CHANNEL_URL");
const transport = new MockTransport({
  url,
  timeoutMs: 2_000,
  pollMs: 20,
  traits: { settle_ms: 50 },
});
const lease = new Lease({ kernel, channel: "mock", owner: required("GW_OWNER") });
const clock = new SystemClock();
const at = (point: string): void => faultPoint(point);
const note = (event: unknown): boolean => process.stderr.write(`${JSON.stringify(event)}\n`);
if ((await lease.take(30_000)) === null) throw new Error("the lease stayed with another program");
const gateway = new Gateway({
  kernel,
  channel: "mock",
  account: "assistant-1",
  traits: transport.traits,
  allow: new Allowlist({ mock: RULES }),
  lease,
  projects: async () => PROJECTS,
  bindings: [],
  session: SESSION,
  clock,
  // stands in: the run of a model, which has tests of its own.
  answer: async ({ text }) => `Έγινε: ${text}`,
  note,
  at,
});
const worker = new OutboxWorker({ kernel, transport, channel: "mock", lease, clock, at });
const channel = await startChannel({ transport, gateway, worker, note, pauseMs: 20 });
const wanted = Number(required("GW_REPLIES"));
const isDone = async (): Promise<boolean> => {
  const { count } = (await (await fetch(`${url}/arrived`)).json()) as { count: number };
  // The kernel is asked only at the end: a test may take it away before.
  if (count < wanted) return false;
  for (const target of ["gateway/mock", "inbound/mock"])
    if ((await kernel.call("ledger.outbox_pending", { target, limit: 1 })).length > 0) return false;
  return true;
};
while (!(await isDone())) await new Promise((done) => setTimeout(done, 20));
await channel.close();
kernel.close();
