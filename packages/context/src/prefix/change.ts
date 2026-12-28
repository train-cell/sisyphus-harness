/**
 * What it costs to change the model, the effort or the tools in the middle of a session (plan 7.3). The provider has the
 * conversation in its cache for one model with one set of tools, and after a change it reads everything again. The cost is
 * worked out before the change, and `Conversation.apply` takes only a change that was worked out.
 */
import type { ModelInfo } from "@harness/runtime";
import { ContextError } from "../errors.ts";
import type { StablePrefix } from "./prefix.ts";

export interface Setup {
  readonly model: ModelInfo;
  readonly effort: string | null;
  readonly prefix: StablePrefix;
}

export type ChangeKind = "model" | "effort" | "tools";

export interface ChangePlan {
  readonly kinds: readonly ChangeKind[];
  readonly next: Setup;
  /** Tokens that the cache holds now and that are read again. An upper bound. */
  readonly lostTokens: number;
  /** Dollars more than without the change. Null: the price is not known, or the model runs here and costs time only. */
  readonly extraCost: number | null;
  /** Nothing was sent yet, so nothing is lost. */
  readonly free: boolean;
  /** For the user, in both languages. */
  readonly notice: { readonly el: string; readonly en: string };
}

export function planChange(now: Setup, next: Partial<Setup>, sentTokens: number): ChangePlan {
  const wanted: Setup = { ...now, ...next };
  const kinds: ChangeKind[] = [];
  if (wanted.model.id !== now.model.id) kinds.push("model");
  // Providers keep the depth of thinking in the key of the cache, at least for the conversation.
  if (wanted.effort !== now.effort) kinds.push("effort");
  if (wanted.prefix.toolsSha256 !== now.prefix.toolsSha256) kinds.push("tools");
  // The instructions and the files of the project wait for the next session or the next compaction (plan 4 rule 1).
  if (wanted.prefix.text !== now.prefix.text) {
    throw new ContextError(
      "ERR_PREFIX_FIXED",
      "the text of the prefix does not change in a session",
    );
  }
  const lostTokens = kinds.length === 0 ? 0 : sentTokens;
  const extraCost = costOfReading(wanted.model, lostTokens);
  return Object.freeze({
    kinds,
    next: wanted,
    lostTokens,
    extraCost,
    free: lostTokens === 0,
    notice: changeNotice(kinds, lostTokens, wanted.model),
  });
}

/** Dollars more than from the cache, for so many tokens that are read again. */
function costOfReading({ price }: Pick<ModelInfo, "price">, tokens: number): number | null {
  if (price === null) return null;
  const { cacheWritePerMtok, inputPerMtok, cachedInputPerMtok } = price;
  return (tokens * ((cacheWritePerMtok ?? inputPerMtok) - cachedInputPerMtok)) / 1_000_000;
}

const NAMES: Readonly<Record<ChangeKind, readonly [string, string]>> = {
  model: ["το μοντέλο", "the model"],
  effort: ["η προσπάθεια", "the effort"],
  tools: ["τα εργαλεία", "the tools"],
};

/** For the user, before the change applies. `isLocal`: the model runs on this computer, where reading again costs nobody money. */
export function changeNotice(
  kinds: readonly ChangeKind[],
  lost: number,
  model: Pick<ModelInfo, "price">,
  isLocal = false,
): ChangePlan["notice"] {
  if (kinds.length === 0) return { el: "Δεν αλλάζει τίποτα.", en: "Nothing changes." };
  const [el, en] = [0, 1].map((at) => kinds.map((kind) => NAMES[kind][at]).join(", "));
  if (lost === 0) {
    return {
      el: `Αλλάζει: ${el}. Δεν χάνεται τίποτα.`,
      en: `This changes ${en}. Nothing is lost.`,
    };
  }
  const cost = costOfReading(model, lost);
  const price = cost === null ? null : `$${cost.toFixed(4)}`;
  const [inGreek, inEnglish] = isLocal
    ? ["Αυτό κοστίζει χρόνο και όχι χρήματα.", "That costs time and no money."]
    : price === null
      ? ["Η τιμή δεν είναι γνωστή.", "The price is not known."]
      : [`Επιπλέον κόστος έως ${price}.`, `Extra cost up to ${price}.`];
  return {
    el: `Αλλάζει: ${el}. Έως ${lost} tokens διαβάζονται ξανά. ${inGreek}`,
    en: `This changes ${en}. Up to ${lost} tokens are read again. ${inEnglish}`,
  };
}
