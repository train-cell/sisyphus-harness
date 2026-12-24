/**
 * Which routes may do the work at all (plan H8 "Eligibility first"). It only takes routes away: no answer here gives a run more than
 * its contract has. Every reason is said, not only the first one.
 */
import { type Ability, type Errand, estimateOf, type Route } from "./route.ts";

export type RefusalCode =
  | "stays_here"
  | "provider_not_allowed"
  | "not_the_named_one"
  | "ability_missing"
  | "too_long"
  | "too_slow"
  | "no_tokens_left"
  | "no_money_left"
  | "price_unknown"
  | "owner_limit"
  | "closed"
  | "instead_of_local";

export interface Refusal {
  readonly code: RefusalCode;
  readonly text: string;
}

const NEEDS: Readonly<Record<Ability, string>> = {
  tools: "it cannot call tools",
  tools_at_once: "it cannot make two calls together",
  structured_output: "it cannot answer in a given form",
};

export function refusalsOf(route: Route, errand: Errand): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (code: RefusalCode, text: string) => found.push({ code, text });
  const { privacy, named, needs } = errand;
  const estimate = estimateOf(route, errand);
  if (privacy.localOnly && !route.isLocal)
    refuse("stays_here", "it is not on this computer, and this work stays here");
  if (!privacy.allowedProviders.includes(route.providerId))
    refuse("provider_not_allowed", `the contract does not allow ${route.providerId}`);
  if (
    (named.routeId !== undefined && named.routeId !== route.routeId) ||
    (named.providerId !== undefined && named.providerId !== route.providerId)
  )
    refuse("not_the_named_one", "you have named another one");
  for (const need of needs)
    if (route.abilities[need] === false) refuse("ability_missing", NEEDS[need]);
  // Only what nobody can shorten counts. A model that was named is refused when it is certain, any other one when it may be.
  const { low, high, held } = errand.inputTokens;
  const fixed = (named.routeId === undefined ? high : low) - held;
  if (fixed >= route.contextWindow)
    refuse("too_long", `the work has ${fixed} tokens, and it reads ${route.contextWindow}`);
  const ms = leastMs(route);
  if (errand.msLeft !== null && (errand.msLeft <= 0 || (ms !== null && ms >= errand.msLeft)))
    refuse("too_slow", `only ${Math.max(0, Math.round(errand.msLeft / 1000))} seconds are left`);
  if (errand.tokensLeft !== null && estimate.input_tokens_high >= errand.tokensLeft)
    refuse("no_tokens_left", `only ${Math.max(0, errand.tokensLeft)} tokens are left`);
  if (errand.usdLeft !== null) {
    const cost = estimate.cost_usd_high;
    if (cost === null) {
      // Whoever names a model takes it as it is. Nobody else spends money without knowing how much.
      if (errand.usdLeft <= 0 || named.routeId === undefined)
        refuse("price_unknown", "nobody has said what it costs, so no limit holds");
    }
    // What costs nothing is allowed also when no money is left.
    else if (cost > 0 && cost > errand.usdLeft)
      refuse("no_money_left", `one request can cost $${cost.toFixed(4)}, and less is left`);
  }
  if (route.ownerLimit !== null) refuse("owner_limit", route.ownerLimit);
  if (route.closed !== null) refuse("closed", route.closed);
  return found;
}

/** A model of this computer that would do, if only it answered. */
export const isAwayLocal = (route: Route, refusals: readonly Refusal[]): boolean =>
  route.isLocal && refusals.length === 1 && refusals[0]?.code === "closed";

/** Until its first word, when everything goes well. Null when nobody has measured it. */
function leastMs({ speed, queue }: Route): number | null {
  return speed === null ? null : speed.firstTokenMs * (1 + queue);
}
