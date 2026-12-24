/** A sender of webhooks, as the standard describes one: it signs the ID, the time and the exact bytes, and sends them over real HTTP. */
import { createHmac, randomBytes } from "node:crypto";
import { SystemClock } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import type { Trouble } from "../../src/core/listen.ts";
import { GATEWAY_FLAGS } from "../../src/core/switch.ts";
import { checkHooks } from "../../src/webhooks/config.ts";
import { startWebhooks, type WebhookOptions } from "../../src/webhooks/receiver.ts";
import type { TestHome } from "./kernel.ts";

/** A secret in the form of the standard, made now and never written into a file. */
export const secretFor = (): string => `whsec_${randomBytes(32).toString("base64")}`;

export function sign(secret: string, id: string, timestamp: string, body: Buffer): string {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const text = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), body]);
  return `v1,${createHmac("sha256", key).update(text).digest("base64")}`;
}

export const HOOKS = checkHooks([
  { name: "calendar", secret: "webhook.calendar", event: "calendar_changed" },
  { name: "build", secret: "webhook.build", event: "build_done" },
]);

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** Turns one of the two doors on or off, as the owner does it. */
export async function turn(
  owner: KernelClient,
  which: keyof typeof GATEWAY_FLAGS,
  on: boolean,
): Promise<void> {
  await owner.call("flags.set", {
    flag_id: GATEWAY_FLAGS[which].flag_id,
    model_id: "*",
    value: { kind: "switch", value: on },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
  });
}

/** The receiver as a program starts it, with a real kernel that has the secret. */
export async function openWebhooks(home: TestHome, over: Partial<WebhookOptions> = {}) {
  const troubles: Trouble[] = [];
  const door = await startWebhooks({
    kernel: home.system,
    hooks: async () => HOOKS,
    clock: new SystemClock(),
    note: (trouble) => troubles.push(trouble),
    ...over,
  });
  return { ...door, troubles };
}

export interface SignedPost {
  readonly id: string;
  readonly secret: string;
  readonly event?: unknown;
  /** The exact bytes, in place of `event`. */
  readonly body?: Buffer;
  readonly timestamp?: number;
  readonly signatures?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface Reply {
  readonly status: number;
  readonly json: unknown;
}

export async function postSigned(url: string, path: string, post: SignedPost): Promise<Reply> {
  const timestamp = String(post.timestamp ?? nowSeconds());
  const body = post.body ?? Buffer.from(JSON.stringify(post.event ?? {}), "utf8");
  const response = await fetch(`${url}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": post.id,
      "webhook-timestamp": timestamp,
      "webhook-signature": post.signatures ?? sign(post.secret, post.id, timestamp, body),
      ...post.headers,
    },
    body: new Uint8Array(body),
  });
  const text = await response.text();
  return { status: response.status, json: text === "" ? null : JSON.parse(text) };
}

/** The code of a refusal, with its status. */
export const refusalOf = ({ status, json }: Reply): string =>
  `${status} ${(json as { error?: { code?: string } } | null)?.error?.code ?? "-"}`;
