/**
 * Where a webhook's signing keys come from (plan Appendix B "Secrets": "webhook HMAC secrets ... never in config.yaml, SQLite,
 * telemetry or Git"). The kernel keeps them. It has no method that gives a secret's value to a verifier, and that is deliberate: a
 * generic call must never return a credential. The kernel source therefore refuses until a broker exists, and webhooks stay off.
 */
import type { KernelClient } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";

export interface KeySource {
  /** The keys of a secret, decoded. Throws ERR_WEBHOOK_KEY_UNAVAILABLE when no key can be had. */
  keysOf(secret: string): Promise<readonly Buffer[]>;
}

/** Asks the kernel whether a secret is set. It never gets the value, so it cannot verify anything yet. */
export function kernelKeySource(kernel: KernelClient): KeySource {
  return {
    async keysOf(secret: string): Promise<readonly Buffer[]> {
      const status = await kernel.call("trust.secret_status", { name: secret });
      const detail = status.is_set
        ? "the kernel gives its value to no verifier yet"
        : "the secret is not set";
      throw new GatewayError("ERR_WEBHOOK_KEY_UNAVAILABLE", `${detail}; webhooks stay off`);
    },
  };
}

/**
 * Keys that the caller holds. This is the stand-in for the broker that does not exist yet: a test makes the key at run time, sets
 * the same key in the kernel, and then checks the signatures with the key it holds.
 */
export function heldKeys(keys: Readonly<Record<string, readonly Buffer[]>>): KeySource {
  return {
    async keysOf(secret: string): Promise<readonly Buffer[]> {
      const found = keys[secret];
      if (found === undefined || found.length === 0)
        throw new GatewayError("ERR_WEBHOOK_KEY_UNAVAILABLE", "no key is held for this secret");
      return found;
    },
  };
}
