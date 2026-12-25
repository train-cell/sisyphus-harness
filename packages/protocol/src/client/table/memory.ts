/** The `memory.*` methods: the index of the vault of notes (memory.rs, plan §9.1 and H7). */
import type { ContractTypes } from "../../contracts.generated.ts";
import {
  bool,
  contract,
  int,
  list,
  nullable,
  num,
  object,
  oneOf,
  optional,
  str,
} from "../checks.ts";
import { type Page, page } from "./page.ts";
import { OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";
import type { Listing } from "./store.ts";

type C = ContractTypes;

export interface RefusedNote {
  readonly note_id: string;
  readonly rel_path: string;
  readonly code: string;
  readonly message: string;
}
export interface IndexSync {
  readonly indexed: number;
  readonly removed: number;
  /** Notes whose file is new or changed: send them. */
  readonly wanted: string[];
  readonly refused: RefusedNote[];
  /** Every project that has notes in the index. */
  readonly projects: string[];
}
export interface NoteStamp {
  readonly note_id: string;
  readonly source_sha256: string;
}
/** One note as the vault read it from its file. */
export interface NoteDraft {
  readonly note_id: string;
  readonly rel_path: string;
  readonly source_sha256: string;
  readonly project_id: string;
  readonly layer: C["MemoryLayer"];
  readonly title: string;
  readonly about?: string | null;
  readonly body: string;
  readonly tags: string[];
  readonly valid_from: string;
  readonly valid_to?: string | null;
  readonly expired_reason?: string | null;
  readonly replaces: string[];
  readonly derived_from: string[];
  readonly pinned: boolean;
  readonly ai_visible: boolean;
  readonly probation: boolean;
  readonly origin_id: string;
  readonly evidence: C["EvidenceHandle"][];
  readonly confidence: number;
}
export interface SyncRequest {
  readonly project_id: string;
  readonly present?: NoteStamp[] | null;
  readonly notes?: NoteDraft[] | null;
  readonly forget?: string[] | null;
}
export interface NoteSearch {
  readonly project_id: string;
  readonly query: string;
  readonly for_ai: boolean;
  readonly limit: number;
  /** Only these notes: a search by meaning asks which of its hits may be shown. */
  readonly among?: string[] | null;
  readonly rules?: C["SearchRules"] | null;
}
export interface NoteRef {
  readonly note_id: string;
}
export interface NoteApproval {
  readonly note_id: string;
  /** The digest of the claim that was looked at. */
  readonly content_sha256: string;
  /** Only for the system: the independent sessions in which the claim came up. */
  readonly sessions?: string[] | null;
}
export interface ApprovedNote {
  readonly note: C["NoteHeader"];
  /** Claims that the note comes after and does not end, because nobody confirmed what corrected them. */
  readonly still_in_force: string[];
}
export interface NoteRejection {
  readonly note_id: string;
  readonly content_sha256: string;
  readonly reason: string;
}
/** A note without its text, and two notes that belong together because a file says so, or because both answer one question. */
export interface GraphNode {
  readonly note_id: string;
  readonly rel_path: string;
  readonly title: string;
  readonly layer: C["MemoryLayer"];
  readonly about: string | null;
  readonly tags: string[];
  readonly pinned: boolean;
  readonly ai_visible: boolean;
  readonly probation: boolean;
  readonly valid_to: string | null;
  readonly updated_at: string;
}
export interface GraphEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: "made_from" | "corrects" | "same_question";
}
/** Pinned notes first and then the newest. What had no room is counted. */
export interface NoteGraph {
  readonly nodes: GraphNode[];
  readonly edges: GraphEdge[];
  readonly left_out: number;
  readonly edges_left_out: number;
}
export type ProbationList = Listing & { readonly project_id: string };

export interface MemoryMethods {
  "memory.index_sync": { params: SyncRequest; result: IndexSync };
  "memory.fts_search": { params: NoteSearch; result: C["MemoryHit"][] };
  "memory.get_note": { params: NoteRef; result: C["NoteHeader"] };
  "memory.graph": { params: { project_id: string; limit?: number }; result: NoteGraph };
  "memory.list_probation": { params: ProbationList; result: Page<C["NoteHeader"]> };
  "memory.approve_probation": { params: NoteApproval; result: ApprovedNote };
  "memory.reject_probation": { params: NoteRejection; result: C["NoteHeader"] };
}

const noteStamp = object<NoteStamp>({ note_id: str, source_sha256: str });

const noteDraft = object<NoteDraft>({
  note_id: str,
  rel_path: str,
  source_sha256: str,
  project_id: str,
  layer: contract("MemoryLayer"),
  title: str,
  about: optional(nullable(str)),
  body: str,
  tags: list(str),
  valid_from: str,
  valid_to: optional(nullable(str)),
  expired_reason: optional(nullable(str)),
  replaces: list(str),
  derived_from: list(str),
  pinned: bool,
  ai_visible: bool,
  probation: bool,
  origin_id: str,
  evidence: list(contract("EvidenceHandle")),
  confidence: num,
});

export const memorySpecs: Specs<MemoryMethods> = {
  "memory.index_sync": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "SyncRequest", result: "IndexSync" },
    params: object<SyncRequest>({
      project_id: str,
      present: optional(nullable(list(noteStamp))),
      notes: optional(nullable(list(noteDraft))),
      forget: optional(nullable(list(str))),
    }),
    result: object<IndexSync>({
      indexed: int,
      removed: int,
      wanted: list(str),
      refused: list(object<RefusedNote>({ note_id: str, rel_path: str, code: str, message: str })),
      projects: list(str),
    }),
  },
  "memory.fts_search": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "NoteSearch", result: "[MemoryHit]" },
    params: object<NoteSearch>({
      project_id: str,
      query: str,
      for_ai: bool,
      limit: int,
      among: optional(nullable(list(str))),
      rules: optional(nullable(contract("SearchRules"))),
    }),
    result: list(contract("MemoryHit")),
  },
  "memory.get_note": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "NoteRef", result: "NoteHeader" },
    params: object<NoteRef>({ note_id: str }),
    result: contract("NoteHeader"),
  },
  "memory.graph": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "GraphRequest", result: "NoteGraph" },
    params: object<MemoryMethods["memory.graph"]["params"]>({
      project_id: str,
      limit: optional(int),
    }),
    result: object<NoteGraph>({
      nodes: list(
        object<GraphNode>({
          note_id: str,
          rel_path: str,
          title: str,
          layer: contract("MemoryLayer"),
          about: nullable(str),
          tags: list(str),
          pinned: bool,
          ai_visible: bool,
          probation: bool,
          valid_to: nullable(str),
          updated_at: str,
        }),
      ),
      edges: list(
        object<GraphEdge>({
          from: str,
          to: str,
          kind: oneOf("made_from", "corrects", "same_question"),
        }),
      ),
      left_out: int,
      edges_left_out: int,
    }),
  },
  "memory.list_probation": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ProbationList", result: "ProbationPage" },
    params: object<ProbationList>({
      project_id: str,
      limit: optional(int),
      cursor: optional(nullable(str)),
    }),
    result: page(contract("NoteHeader")),
  },
  "memory.approve_probation": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "NoteApproval", result: "ApprovedNote" },
    params: object<NoteApproval>({
      note_id: str,
      content_sha256: str,
      sessions: optional(nullable(list(str))),
    }),
    result: object<ApprovedNote>({ note: contract("NoteHeader"), still_in_force: list(str) }),
  },
  "memory.reject_probation": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "NoteRejection", result: "NoteHeader" },
    params: object<NoteRejection>({ note_id: str, content_sha256: str, reason: str }),
    result: contract("NoteHeader"),
  },
};
