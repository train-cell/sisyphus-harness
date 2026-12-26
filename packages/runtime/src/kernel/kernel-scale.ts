/**
 * What a server on this computer that wants no key was asked, for the kernel to weigh. Such a request does not go through the kernel, and without
 * this it would never learn what these models really count (decision 0002, `tokenizer.calibrate_drift`). The kernel keeps nothing of the text.
 */
import { join } from "node:path";
import { KernelClient, Token } from "@harness/protocol";
import type { SentRequest } from "../providers/transport.ts";
import type { CarrierOptions } from "./kernel-carrier.ts";

/** Longer than any weighing takes, the connection included. A kernel that hangs costs the run no more than this for each of the two. */
const DEADLINE_MS = 1_000;

export interface ScaleOptions extends CarrierOptions {
  readonly modelId: string;
}

export function kernelScale(options: ScaleOptions): (sent: SentRequest) => Promise<void> {
  const { appHome, grant, providerId, modelId } = options;
  const weigh = async ({ body, chargeId, refusal }: SentRequest) => {
    const client = await KernelClient.connectWith({
      socketPath: join(appHome, "run", "kernel.sock"),
      token: new Token(grant.run_token),
      deadlineMs: DEADLINE_MS,
    });
    try {
      await client.call(
        "tokenizer.weigh_request",
        {
          ...{ run_id: grant.run.run_id, entry_id: chargeId, provider: providerId },
          ...{ model_id: modelId, body, refusal },
        },
        { deadlineMs: DEADLINE_MS },
      );
    } finally {
      client.close();
    }
  };
  // intentionally ignored: without it one row is missing, and the run itself has lost nothing
  return (sent) => weigh(sent).catch(() => undefined);
}
