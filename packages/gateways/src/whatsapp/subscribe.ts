/**
 * The subscription to the alerts, asked for from the owner's own chat (plan §13, R44). The owner sets the limits when the channel starts:
 * the numbers that may be subscribed, and the most days one subscription may last. Inside them the owner may subscribe and unsubscribe from
 * the chat; outside them nothing is subscribed, and the answer says why.
 */
import type { Clock } from "@harness/cron";
import { canonicalId } from "./identity.ts";
import { subscribeAlerts, unsubscribeAlerts } from "./subscription.ts";
import { type Language, say } from "./words.ts";

const DAY_MS = 86_400_000;

export interface SubscriptionLimits {
  /** The WhatsApp numbers that the owner allows as destinations, in any spelling that `canonicalId` takes. */
  readonly destinations: readonly string[];
  /** The most days that one subscription may last. */
  readonly max_days: number;
}

export type SubscribeCommand =
  | { readonly kind: "subscribe"; readonly destination: string; readonly days: string }
  | { readonly kind: "unsubscribe" };

export interface SubscribeOptions {
  readonly appHome: string;
  readonly clock: Clock;
  readonly limits: SubscriptionLimits | undefined;
  readonly aliases: ReadonlyMap<string, string>;
}

/** The answer to `/subscribe` or `/unsubscribe`, in the language of the message. Nothing is changed when the answer is a refusal. */
export function answerSubscribe(
  options: SubscribeOptions,
  command: SubscribeCommand,
  language: Language,
): string {
  const { appHome, clock, limits, aliases } = options;
  if (command.kind === "unsubscribe") {
    unsubscribeAlerts(appHome);
    return say("unsubscribe_done", language);
  }
  if (limits === undefined) return say("subscribe_off", language);
  const destination = canonicalId(command.destination, aliases);
  const allowed = limits.destinations.map((id) => canonicalId(id, aliases));
  if (destination === undefined || !allowed.includes(destination))
    return say("subscribe_destination", language);
  const days = Number(command.days);
  if (!Number.isInteger(days) || days < 1 || days > limits.max_days)
    return say("subscribe_days", language, { max: String(limits.max_days) });
  const until = new Date(clock.now().getTime() + days * DAY_MS).toISOString();
  subscribeAlerts(appHome, destination, until);
  return say("subscribe_done", language, { destination, until: until.slice(0, 10) });
}
