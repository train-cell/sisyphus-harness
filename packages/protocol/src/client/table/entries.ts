/** The search over past conversations: `ledger.session_search` and `ledger.get_entry` (entries.rs, plan §9.1 and H7). */
import type { ContractTypes } from "../../contracts.generated.ts";
import { bool, contract, int, list, nullable, object, optional, str } from "../checks.ts";
import { type Page, page } from "./page.ts";
import { OWNER_SYSTEM, type Specs } from "./shape.ts";

type C = ContractTypes;

/** Where to look: one project, or all of them, which only the owner may choose. */
export interface EntryScope {
  readonly project_id?: string | null;
  readonly all_projects?: boolean;
}
export interface EntrySearch extends EntryScope {
  readonly query: string;
  readonly limit: number;
  readonly session_id?: string | null;
  /** Every conversation but this one. */
  readonly except_session_id?: string | null;
  /** Only conversations that may go to a model on another computer: each run of them was free to leave, and none worked with a model here. */
  readonly may_leave?: boolean;
  readonly roles?: C["SessionRole"][] | null;
  readonly git_branch?: string | null;
  /** From this moment on, in UTC. */
  readonly since?: string | null;
  /** Before this moment, in UTC. */
  readonly until?: string | null;
  /** Only conversations with a run that ended like this. */
  readonly outcome?: C["TerminalState"] | null;
  readonly cursor?: string | null;
  readonly rules?: C["SearchRules"] | null;
}
export interface EntryCopy {
  readonly entry_id: string;
  readonly session_id: string;
}
/** A place in a conversation that answers the question. */
export interface EntryHit {
  readonly entry_id: string;
  readonly session_id: string;
  readonly project_id: string;
  readonly git_branch: string | null;
  /** Where the conversation was held. In one of a schedule (`cron`) no person says anything, whatever the role is. */
  readonly surface: C["Surface"];
  readonly turn_index: number;
  /** Who said it. What a tool wrote is never the word of the person. */
  readonly role: C["SessionRole"];
  readonly created_at: string;
  /** The original text of the place, or nothing when the text is gone. */
  readonly passage: string;
  /** The characters of the passage in the whole text, counted in Unicode code points. */
  readonly start: number;
  readonly end: number;
  readonly score: C["ScoreParts"];
  /** The same entry in forks and other conversations that the question covers. */
  readonly also_in: EntryCopy[];
}
export interface EntryRequest extends EntryScope {
  readonly entry_id: string;
  /** An entry that may not go to a model on another computer is as unknown as one that never was. */
  readonly may_leave?: boolean;
}
export interface EntryPlace {
  readonly entry_id: string;
  readonly session_id: string;
  readonly project_id: string;
  readonly surface: C["Surface"];
  readonly turn_index: number;
  readonly role: C["SessionRole"];
  readonly content_sha256: string;
  readonly created_at: string;
}

export interface EntryMethods {
  "ledger.get_entry": { params: EntryRequest; result: EntryPlace };
  "ledger.session_search": { params: EntrySearch; result: Page<EntryHit> };
}

const role = contract("SessionRole");
const surface = contract("Surface");

export const entrySpecs: Specs<EntryMethods> = {
  "ledger.get_entry": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "EntryRequest", result: "EntryPlace" },
    params: object<EntryRequest>({
      entry_id: str,
      project_id: optional(nullable(str)),
      all_projects: optional(bool),
      may_leave: optional(bool),
    }),
    result: object<EntryPlace>({
      entry_id: str,
      session_id: str,
      project_id: str,
      surface,
      turn_index: int,
      role,
      content_sha256: str,
      created_at: str,
    }),
  },
  "ledger.session_search": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "EntrySearch", result: "EntryPage" },
    params: object<EntrySearch>({
      project_id: optional(nullable(str)),
      all_projects: optional(bool),
      query: str,
      limit: int,
      session_id: optional(nullable(str)),
      except_session_id: optional(nullable(str)),
      may_leave: optional(bool),
      roles: optional(nullable(list(role))),
      git_branch: optional(nullable(str)),
      since: optional(nullable(str)),
      until: optional(nullable(str)),
      outcome: optional(nullable(contract("TerminalState"))),
      cursor: optional(nullable(str)),
      rules: optional(nullable(contract("SearchRules"))),
    }),
    result: page(
      object<EntryHit>({
        entry_id: str,
        session_id: str,
        project_id: str,
        git_branch: nullable(str),
        surface,
        turn_index: int,
        role,
        created_at: str,
        passage: str,
        start: int,
        end: int,
        score: contract("ScoreParts"),
        also_in: list(object<EntryCopy>({ entry_id: str, session_id: str })),
      }),
    ),
  },
};
