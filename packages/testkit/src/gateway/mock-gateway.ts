/**
 * Mock gateway: a channel double for every test, evaluation and demo (plan §13). It never leaves the
 * process, and it works only under an egress guard, so that finish() can prove it. Scripted outcomes decide whether a send is delivered, fails, or times out with the delivery
 * unknown. An unknown delivery is never sent again until someone reconciles it.
 */

import { activeEgressGuard, type EgressGuard } from "../egress/guard.ts";
import { TestkitError } from "../errors.ts";

export type Delivery = "acked" | "unknown" | "failed";

export interface SendRequest {
  to: string;
  text: string;
  idempotencyKey: string;
}

export interface SendResult {
  state: Delivery;
  /** True when the key was seen before, so nothing new was sent. */
  duplicate: boolean;
}

export interface OutboxEntry {
  id: number;
  to: string;
  text: string;
  idempotencyKey: string;
  state: Delivery;
  attempts: number;
  reconciled: boolean;
}

export interface InboundMessage {
  from: string;
  text: string;
}

export interface GatewayOptions {
  /** The guard that finish() asks. The one that is on top now when none is given. */
  guard?: EgressGuard;
}

export interface MockGateway {
  readonly mode: "mock";
  send(request: SendRequest): Promise<SendResult>;
  receive(): Promise<InboundMessage | undefined>;
  deliverInbound(message: InboundMessage): void;
  /** The next new sends get these outcomes, in order. Later sends are acked. */
  script(outcomes: readonly Delivery[]): void;
  reconcile(key: string, outcome: "acked" | "failed"): void;
  outbox(): readonly OutboxEntry[];
  renderOutbox(): string;
  /** Throws ERR_EGRESS_RECORDED when the guard saw any outgoing connection. */
  finish(): { sent: number; acked: number; unknown: number; failed: number };
}

export function createMockGateway(options: GatewayOptions = {}): MockGateway {
  const guard = options.guard ?? activeEgressGuard();
  if (guard === undefined)
    throw new TestkitError(
      "ERR_GATEWAY_NO_GUARD",
      "the mock gateway needs an egress guard; without one nobody sees an outgoing connection",
    );
  const entries: OutboxEntry[] = [];
  const inbound: InboundMessage[] = [];
  let scripted: Delivery[] = [];

  const deliver = (entry: OutboxEntry): void => {
    entry.attempts += 1;
    entry.state = scripted.shift() ?? "acked";
  };

  return {
    mode: "mock",
    async send(request: SendRequest): Promise<SendResult> {
      const existing = entries.find((entry) => entry.idempotencyKey === request.idempotencyKey);
      if (
        existing !== undefined &&
        (existing.to !== request.to || existing.text !== request.text)
      ) {
        // Calling it a duplicate would lose the new message without a word.
        throw new TestkitError(
          "ERR_GATEWAY_KEY_REUSED",
          "this key was used for a message with another text or receiver",
        );
      }
      if (existing !== undefined && existing.state !== "failed") {
        return { state: existing.state, duplicate: true };
      }
      if (existing !== undefined) {
        deliver(existing);
        return { state: existing.state, duplicate: false };
      }
      const entry: OutboxEntry = {
        id: entries.length + 1,
        to: request.to,
        text: request.text,
        idempotencyKey: request.idempotencyKey,
        state: "acked",
        attempts: 0,
        reconciled: false,
      };
      entries.push(entry);
      deliver(entry);
      return { state: entry.state, duplicate: false };
    },
    async receive(): Promise<InboundMessage | undefined> {
      return inbound.shift();
    },
    deliverInbound(message: InboundMessage): void {
      inbound.push(message);
    },
    script(outcomes: readonly Delivery[]): void {
      scripted = [...outcomes];
    },
    reconcile(key: string, outcome: "acked" | "failed"): void {
      const entry = entries.find((item) => item.idempotencyKey === key);
      if (entry === undefined)
        throw new TestkitError("ERR_GATEWAY_UNKNOWN_KEY", "no send has this key");
      if (entry.state !== "unknown")
        throw new TestkitError(
          "ERR_GATEWAY_NOT_UNKNOWN",
          "only an unknown delivery needs reconciling",
        );
      entry.state = outcome;
      entry.reconciled = true;
    },
    outbox(): readonly OutboxEntry[] {
      return entries.map((entry) => ({ ...entry }));
    },
    renderOutbox(): string {
      return entries
        .map(
          (entry) =>
            `${entry.id}. ${entry.state} to=${entry.to} key=${entry.idempotencyKey} text=${JSON.stringify(entry.text)}`,
        )
        .join("\n");
    },
    finish() {
      guard.assertZeroExternalEgress();
      const count = (state: Delivery): number =>
        entries.filter((entry) => entry.state === state).length;
      return {
        sent: entries.length,
        acked: count("acked"),
        unknown: count("unknown"),
        failed: count("failed"),
      };
    },
  };
}

/** Only APP_GATEWAY_MODE=mock is available here. A real channel needs its own session and approval. */
export function selectGateway(
  env: Record<string, string | undefined>,
  options: GatewayOptions = {},
): MockGateway {
  const mode = env.APP_GATEWAY_MODE;
  if (mode === undefined) {
    throw new TestkitError(
      "ERR_GATEWAY_MODE",
      "APP_GATEWAY_MODE is not set; the test kit offers only mock",
    );
  }
  if (mode !== "mock")
    throw new TestkitError(
      "ERR_GATEWAY_MODE",
      `gateway mode ${mode} is not available in the test kit`,
    );
  return createMockGateway(options);
}
