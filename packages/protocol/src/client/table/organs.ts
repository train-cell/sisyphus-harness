/**
 * The account of skills and other organs (organs.rs, plan §9.3 and §10.7), and the words of a text as the search reads them
 * (tokenizer.rs, H7).
 */
import type { ContractTypes } from "../../contracts.generated.ts";
import { bool, contract, int, list, nullable, object, optional, str } from "../checks.ts";
import { type Page, page } from "./page.ts";
import { OWNER, OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";
import { type Listing, listing } from "./store.ts";

type C = ContractTypes;

/** What a curator found out. Whether the organ is pinned is the owner's decision, so it is no part of it. */
export interface OrganReport {
  readonly organ_id: string;
  readonly organ_kind: C["OrganKind"];
  readonly provenance: C["OriginKind"];
  readonly state: C["OrganState"];
  readonly state_since_utc: string;
  readonly invocations_30d: number;
  readonly errors_30d: number;
  readonly avg_prompt_tokens: number;
  readonly avg_wall_ms: number;
  readonly last_used_utc?: string | null;
  readonly installed_sha256: string;
}
export interface OrganPin {
  readonly organ_id: string;
  readonly pinned: boolean;
}
/** What real work did with one organ. Trials, replays and tests do not count. */
export interface OrganUse {
  readonly organ_id: string;
  readonly uses: number;
  readonly errors: number;
  /** It was used and should not have been, says the person. */
  readonly wrong: number;
  /** It should have been used, says the person. */
  readonly missed: number;
  /** Runs that had it at hand, whether they used it or not. */
  readonly offered: number;
  readonly avg_prompt_tokens: number | null;
  readonly avg_wall_ms: number | null;
  readonly last_used_utc: string | null;
  readonly last_used_by_cron_utc: string | null;
}
export interface SearchTexts {
  readonly texts: string[];
  readonly rules?: C["SearchRules"] | null;
}
export interface SearchWord {
  /** Without accents and capitals. */
  readonly word: string;
  /** Its other forms and aliases. */
  readonly others: string[];
  /** A word that says little about a text, such as an article. */
  readonly is_filler: boolean;
}

export interface OrganMethods {
  "ledger.record_organ": { params: OrganReport; result: C["OrganMetrics"] };
  "ledger.organ_accounts": { params: Listing; result: Page<C["OrganMetrics"]> };
  "ledger.pin_organ": { params: OrganPin; result: C["OrganMetrics"] };
  "ledger.organ_usage": { params: { readonly since_utc: string }; result: OrganUse[] };
  "tokenizer.tokenize_search": { params: SearchTexts; result: { texts: SearchWord[][] } };
}

export const organSpecs: Specs<OrganMethods> = {
  "ledger.record_organ": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "OrganReport", result: "OrganMetrics" },
    params: object<OrganReport>({
      organ_id: str,
      organ_kind: contract("OrganKind"),
      provenance: contract("OriginKind"),
      state: contract("OrganState"),
      state_since_utc: str,
      invocations_30d: int,
      errors_30d: int,
      avg_prompt_tokens: int,
      avg_wall_ms: int,
      last_used_utc: optional(nullable(str)),
      installed_sha256: str,
    }),
    result: contract("OrganMetrics"),
  },
  "ledger.organ_accounts": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "Listing", result: "OrganAccounts" },
    params: listing,
    result: page(contract("OrganMetrics")),
  },
  "ledger.pin_organ": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "OrganPin", result: "OrganMetrics" },
    params: object<OrganPin>({ organ_id: str, pinned: bool }),
    result: contract("OrganMetrics"),
  },
  "ledger.organ_usage": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "OrganUsageSince", result: "[OrganUse]" },
    params: object<{ since_utc: string }>({ since_utc: str }),
    result: list(
      object<OrganUse>({
        organ_id: str,
        uses: int,
        errors: int,
        wrong: int,
        missed: int,
        offered: int,
        avg_prompt_tokens: nullable(int),
        avg_wall_ms: nullable(int),
        last_used_utc: nullable(str),
        last_used_by_cron_utc: nullable(str),
      }),
    ),
  },
  "tokenizer.tokenize_search": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "SearchTexts", result: "SearchWords" },
    params: object<SearchTexts>({
      texts: list(str),
      rules: optional(nullable(contract("SearchRules"))),
    }),
    result: object<{ texts: SearchWord[][] }>({
      texts: list(list(object<SearchWord>({ word: str, others: list(str), is_filler: bool }))),
    }),
  },
};
