/**
 * The program as it is, in a process that a test can hold at one reply and then end with SIGKILL. With `GW_HOLD_WORDS` it stops at the reply that
 * has these words: what the reply speaks of is done, the reply is not written down, and the file `GW_HOLD_MARK` says so.
 */
import { writeFileSync } from "node:fs";
import { KernelClient } from "@harness/protocol";

const { GW_HOLD_WORDS: words, GW_HOLD_MARK: mark } = process.env;
if (words === undefined || mark === undefined)
  throw new Error("the words and the mark are missing");

const call = KernelClient.prototype.call;
// watches: for the reply with the words of the test, which waits here for the SIGKILL. Every other call goes to the real kernel as it is.
KernelClient.prototype.call = async function (this: KernelClient, method, params, options) {
  if (method === "ledger.outbox_enqueue" && JSON.stringify(params).includes(words)) {
    writeFileSync(mark, "held\n");
    await new Promise(() => undefined);
  }
  return call.call(this, method, params, options);
} as typeof call;

await import("../../src/bin.ts");
