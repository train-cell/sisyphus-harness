/**
 * The program as it is, in a process that a test can hold at one moment and then end with SIGKILL. With `GW_HOLD_WORDS` it stops at the reply that
 * has these words: what the reply speaks of is done, and the reply is not written down. When the words are the name of a method of the kernel, it
 * stops before it asks for that. The file `GW_HOLD_MARK` says that it has stopped.
 */
import { writeFileSync } from "node:fs";
import { KernelClient } from "@harness/protocol";

const { GW_HOLD_WORDS: words, GW_HOLD_MARK: mark } = process.env;
if (words === undefined || mark === undefined)
  throw new Error("the words and the mark are missing");

const call = KernelClient.prototype.call;
// watches: for the reply or the method of the test, which waits here for the SIGKILL. Every other call goes to the real kernel as it is.
KernelClient.prototype.call = async function (this: KernelClient, method, params, options) {
  const isReply = method === "ledger.outbox_enqueue" && JSON.stringify(params).includes(words);
  if (isReply || method === words) {
    writeFileSync(mark, "held\n");
    await new Promise(() => undefined);
  }
  return call.call(this, method, params, options);
} as typeof call;

await import("../../src/bin.ts");
