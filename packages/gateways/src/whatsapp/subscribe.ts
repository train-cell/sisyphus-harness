/**
 * The subscription to the alerts, asked for from the owner's own chat (plan §13, R44). The owner sets the limits when the channel starts:
 * the numbers that may be subscribed, and the most days one subscription may last. Inside them the owner may subscribe and unsubscribe from
 * the chat; outside them nothing is subscribed, and the answer says why.
 */
import type { Clock } from "@harness/cron";
import { canonicalId } from "./identity.ts";
import { localTimeOf } from "./morning.ts";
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
  /** The zone of the owner, in which the last day is said. */
  readonly zone: string;
}

/** Whether the owner's file allows alerts for this number, in whatever spelling it has there. */
export const isDestination = (
  limits: SubscriptionLimits | undefined,
  destination: string,
  aliases: ReadonlyMap<string, string>,
): boolean => limits?.destinations.some((id) => canonicalId(id, aliases) === destination) === true;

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
  if (destination === undefined || !isDestination(limits, destination, aliases))
    return say("subscribe_destination", language);
  const days = Number(command.days);
  if (!Number.isInteger(days) || days < 1 || days > limits.max_days)
    return say("subscribe_days", language, { max: String(limits.max_days) });
  const until = clock.now().getTime() + days * DAY_MS;
  subscribeAlerts(appHome, destination, new Date(until).toISOString());
  return say("subscribe_done", language, { destination, until: localTimeOf(until, options.zone) });
}
