/** Helpers of the webhook tests: a secret made at run time, and a request signed the way a sender signs it. */
import { randomBytes } from "node:crypto";
import { keyOf, sign } from "../../src/webhooks/signature.ts";

/** A secret in the Standard Webhooks form, made now and never written to a fixture. */
export function secretFor(): string {
  return `whsec_${randomBytes(24).toString("base64")}`;
}

export interface SignedPost {
  readonly id: string;
  readonly key: Buffer;
  readonly event: Record<string, unknown>;
  readonly contentType?: string;
  readonly timestamp?: number;
}

/** Sends a signed request over real HTTP. The body is the exact bytes that the signature covers. */
export async function postSigned(
  base: string,
  path: string,
  post: SignedPost,
): Promise<{ status: number; json: unknown }> {
  const timestamp = String(post.timestamp ?? Math.floor(Date.now() / 1000));
  const body = Buffer.from(JSON.stringify(post.event), "utf8");
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "content-type": post.contentType ?? "application/json",
      "webhook-id": post.id,
      "webhook-timestamp": timestamp,
      "webhook-signature": sign(post.key, post.id, timestamp, body),
    },
    body,
  });
  const text = await response.text();
  return { status: response.status, json: text === "" ? null : JSON.parse(text) };
}

export { keyOf };
