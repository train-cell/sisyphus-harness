/** A route is one way to do a piece of work: one exact model at one provider. An errand is the work that looks for one (plan §8.2, H8). */
import { createHash } from "node:crypto";
import type { ContractTypes } from "@harness/protocol";
import { BYTES_PER_TOKEN, highestCost, mostInputTokens, type Price } from "@harness/runtime";

export type TaskClass = ContractTypes["TaskClass"];
export type UsageEstimate = ContractTypes["UsageEstimate"];
export type RouteOption = ContractTypes["RouteOption"];

export const ABILITIES = ["tools", "tools_at_once", "structured_output"] as const;
export type Ability = (typeof ABILITIES)[number];
export const RISKS = ["low", "high"] as const;
export type Risk = (typeof RISKS)[number];
export const PROJECT_SIZES = ["none", "small", "medium", "large"] as const;
export type ProjectSize = (typeof PROJECT_SIZES)[number];
export const LANGUAGES = ["el", "en", "mixed"] as const;
export type Language = (typeof LANGUAGES)[number];
export const PREFERENCES = ["economy", "balanced", "thorough"] as const;
export type Preference = (typeof PREFERENCES)[number];

export interface Route {
  readonly routeId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly revision: string;
  /** The work stays on this computer. */
  readonly isLocal: boolean;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  /** Null for a model on this computer: it bills nothing. Null for another one: nobody has said its price. */
  readonly price: Price | null;
  /** What was measured or said. An ability that is not here is unknown. */
  readonly abilities: Readonly<Partial<Record<Ability, boolean>>>;
  /** Why it cannot take work now, in plain words, or null. */
  readonly closed: string | null;
  /** The limit of the owner for a turn, a day, a month or this provider that is used up, or null. */
  readonly ownerLimit: string | null;
  /** Work that waits there before this one. */
  readonly queue: number;
  readonly speed: { readonly firstTokenMs: number; readonly tokensPerSecond: number } | null;
}

export interface Errand {
  readonly taskClass: TaskClass;
  readonly language: Language;
  /** The language of the project, for example `python`, or `none`. */
  readonly projectType: string;
  readonly projectSize: ProjectSize;
  readonly risk: Risk;
  readonly needs: readonly Ability[];
  /** The first request. `held` of both is the conversation before it, which can be shortened. */
  readonly inputTokens: { readonly low: number; readonly high: number; readonly held: number };
  readonly outputTokensHigh: number;
  readonly privacy: { readonly localOnly: boolean; readonly allowedProviders: readonly string[] };
  /** What the person has named. It binds. */
  readonly named: { readonly routeId?: string; readonly providerId?: string };
  readonly msLeft: number | null;
  readonly tokensLeft: number | null;
  readonly usdLeft: number | null;
  readonly preference: Preference;
}

/** A name of a model may have marks that no ID has, and two providers may offer the same one. */
export function routeIdOf(providerId: string, modelId: string): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([providerId, modelId]))
    .digest("hex");
  return `route-${digest.slice(0, 16)}`;
}

export const nameOf = ({ providerId, modelId }: Route): string => `${providerId}/${modelId}`;

/** More tools than a run has. The kernel counts something for the words around each one. */
const MOST_TOOLS = 32;

/** What the first request can use at most. The cost is null when nobody knows the price, which is not zero. */
export function estimateOf(route: Route, errand: Errand): UsageEstimate {
  const output = Math.min(errand.outputTokensHigh, route.maxOutputTokens);
  const high = Math.min(errand.inputTokens.high, route.contextWindow);
  return {
    input_tokens_low: Math.min(errand.inputTokens.low, high),
    input_tokens_high: high,
    output_tokens_high: output,
    cost_usd_high: costOfTokens(route, high, output),
  };
}

function costOfTokens({ price, isLocal }: Route, input: number, output: number): number | null {
  if (price === null) return isLocal ? 0 : null;
  // The amount that the run will have to reserve for it. With less, a run would begin that no limit lets ask anything.
  return highestCost(price, mostInputTokens(input * BYTES_PER_TOKEN, MOST_TOOLS), output);
}

export const optionOf = (route: Route, errand: Errand): RouteOption => ({
  route_id: route.routeId,
  provider_id: route.providerId,
  model_id: route.modelId,
  model_revision: route.revision,
  local: route.isLocal,
  estimate: estimateOf(route, errand),
});
