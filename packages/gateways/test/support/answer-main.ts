/**
 * One answer of the owner's device to a question of the kernel, as its own process: two of them at once are two real processes that ask the
 * kernel for the same decision. It says `ready`, waits for a line, answers, and says what the kernel said.
 */
import { once } from "node:events";
import { KernelError } from "@harness/protocol";
import { asDevice } from "../../src/whatsapp/device.ts";
import { required } from "./points.ts";

const params = JSON.parse(required("GW_ANSWER")) as Record<string, unknown>;
process.stdout.write("ready\n");
await once(process.stdin, "data");
process.stdin.destroy();
try {
  await asDevice(required("GW_APP_HOME"), "trust.approval_resolve", params);
  process.stdout.write("taken\n");
} catch (error) {
  if (!(error instanceof KernelError)) throw error;
  process.stdout.write(`${error.code}\n`);
}
