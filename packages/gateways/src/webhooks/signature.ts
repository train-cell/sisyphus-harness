/**
 * Standard Webhooks signatures (plan H9 "Standard Webhooks HMAC-SHA256 verified ingress"). The signed text is the id, the time in
 * seconds and the exact raw body, joined by dots. The header carries `v1,<base64>` for each key that signed it. The comparison is in
 * constant time, and a time more than five minutes away from now is refused, in either direction.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { GatewayError } from "../core/errors.ts";

export const TOLERANCE_SECONDS = 300;
const PREFIX = "whsec_";
const SIGNATURE = /^v1,([A-Za-z0-9+/]{43}=)$/;
const SECONDS = /^[0-9]{1,12}$/;

export interface SignedRequest {
  readonly id: string;
  readonly timestamp: string;
  /** The raw bytes of the body, as they arrived. */
  readonly body: Buffer;
  /** The `webhook-signature` header: space-separated `v1,<base64>` entries. */
  readonly signatures: string;
}

/** The key of a secret in the Standard Webhooks form, `whsec_` and then base64 of at least 16 bytes. */
export function keyOf(secret: string): Buffer {
  if (!secret.startsWith(PREFIX) || secret.length <= PREFIX.length)
    throw new GatewayError(
      "ERR_WEBHOOK_SECRET",
      "the secret has to be in the form whsec_ and base64",
    );
  const key = Buffer.from(secret.slice(PREFIX.length), "base64");
  if (key.length < 16 || Buffer.from(key).toString("base64") !== secret.slice(PREFIX.length))
    throw new GatewayError(
      "ERR_WEBHOOK_SECRET",
      "the secret has to be in the form whsec_ and base64",
    );
  return key;
}

function digestOf(key: Buffer, id: string, timestamp: string, body: Buffer): Buffer {
  return createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest();
}

/** The header value for one key. A sender writes it; the receiver checks it with `verify`. */
export function sign(key: Buffer, id: string, timestamp: string, body: Buffer): string {
  return `v1,${digestOf(key, id, timestamp, body).toString("base64")}`;
}

/** Throws when the request is not from one of `keys`, or when its time is outside the window. The message names no secret. */
export function verify(request: SignedRequest, keys: readonly Buffer[], nowSeconds: number): void {
  if (!SECONDS.test(request.timestamp))
    throw new GatewayError(
      "ERR_WEBHOOK_HEADERS",
      "the time of the webhook is not a number of seconds",
    );
  if (Math.abs(nowSeconds - Number(request.timestamp)) > TOLERANCE_SECONDS)
    throw new GatewayError(
      "ERR_WEBHOOK_TIME",
      "the time of the webhook is more than five minutes from now",
    );
  const given = request.signatures.split(" ").filter((item) => item !== "");
  const valid = given
    .filter((item) => SIGNATURE.test(item))
    .map((item) => Buffer.from(item.slice(3), "base64"));
  if (valid.length === 0)
    throw new GatewayError("ERR_WEBHOOK_SIGNATURE", "no signature of the webhook is valid");
  let matched = false;
  for (const key of keys) {
    const expected = digestOf(key, request.id, request.timestamp, request.body);
    for (const candidate of valid) {
      // Both are 32 bytes, so the comparison runs over the same length each time.
      if (candidate.length === expected.length && timingSafeEqual(candidate, expected))
        matched = true;
    }
  }
  if (!matched)
    throw new GatewayError("ERR_WEBHOOK_SIGNATURE", "no signature of the webhook is valid");
}
