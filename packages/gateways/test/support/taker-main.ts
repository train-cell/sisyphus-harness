/** Takes what waits in the rooms of the hooks once, as its own process, so that a test can end it with SIGKILL in between. */
import { CronService, SystemClock } from "@harness/cron";
import { KernelClient } from "@harness/protocol";
import { faultPoint } from "@harness/testkit";
import { takeWebhooks } from "../../src/webhooks/taker.ts";
import { definePoints, required } from "./points.ts";
import { HOOKS } from "./webhook.ts";

definePoints();
const kernel = await KernelClient.connect({ appHome: required("GW_APP_HOME"), as: "system" });
const calendar = new CronService({ call: kernel.call.bind(kernel), clock: new SystemClock() });
await takeWebhooks({
  kernel,
  calendar,
  clock: new SystemClock(),
  hooks: HOOKS,
  note: (trouble) => process.stderr.write(`${JSON.stringify(trouble)}\n`),
  at: (point) => faultPoint(point),
});
kernel.close();
