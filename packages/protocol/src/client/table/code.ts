/**
 * The `codeidx.*` methods: lines with anchors, edits by anchors, the graph of the code, and the language servers of the owner
 * (servers.rs and methods/code.rs, plan §7.5 and Appendix B). None of them changes a file.
 */
import type { JsonValue } from "../../reader.ts";
import { anyJson, bool, contract, int, list, nullable, object, optional, str } from "../checks.ts";
import { type Specs, SYSTEM } from "./shape.ts";

/** A line of a file as a model sees it. An edit names the anchor and not the text. */
export interface AnchoredLine {
  /** From 1. */
  readonly line: number;
  readonly anchor: string;
  readonly text: string;
}

const anchoredLine = object<AnchoredLine>({ line: int, anchor: str, text: str });

export interface LinesRequest {
  readonly run_id: string;
  readonly path: string;
  /** From 1. */
  readonly from: number;
  readonly count: number;
}

const linesRequest = object<LinesRequest>({
  run_id: contract("Id"),
  path: str,
  from: int,
  count: int,
});

export interface AnchoredLines {
  /** The version of the file. An edit names it. */
  readonly sha256: string;
  /** All lines of the file. */
  readonly count: number;
  readonly lines: AnchoredLine[];
  readonly is_utf8: boolean;
}

const anchoredLines = object<AnchoredLines>({
  sha256: str,
  count: int,
  lines: list(anchoredLine),
  is_utf8: bool,
});

export interface PatchRequest {
  readonly run_id: string;
  readonly path: string;
  readonly base_sha256: string;
  /** The parts of the edit, as `harness-edit` reads them. */
  readonly edits: JsonValue[];
}

const patchRequest = object<PatchRequest>({
  run_id: contract("Id"),
  path: str,
  base_sha256: str,
  edits: list(anyJson),
});

/** What an edit makes of a file: at byte `at`, `remove` bytes give way to `insert_hex`. Nobody has written it. */
export interface PatchProposal {
  readonly before_sha256: string;
  readonly after_sha256: string;
  readonly at: number;
  readonly remove: number;
  readonly insert_hex: string;
  readonly diff: string;
  readonly added: number;
  readonly removed: number;
  /** The changed lines and their neighbours with their new anchors. */
  readonly near: AnchoredLine[];
  readonly remarks: string[];
}

const patchProposal = object<PatchProposal>({
  before_sha256: str,
  after_sha256: str,
  at: int,
  remove: int,
  insert_hex: str,
  diff: str,
  added: int,
  removed: int,
  near: list(anchoredLine),
  remarks: list(str),
});

export interface CodeRun {
  readonly run_id: string;
}

const codeRun = object<CodeRun>({ run_id: contract("Id") });

/** Something that the index does not know. Line 0 is the whole file. */
export interface CodeGap {
  readonly path: string;
  readonly kind: string;
  readonly line: number;
}

const codeGap = object<CodeGap>({ path: str, kind: str, line: int });

export interface CodeGraph {
  readonly files: number;
  /** Files that were read now, because they are new or have changed. */
  readonly read: number;
  readonly removed: number;
  readonly is_complete: boolean;
  readonly gap_count: number;
  /** The first ones. */
  readonly gaps: CodeGap[];
  readonly duration_ms: number;
}

const codeGraph = object<CodeGraph>({
  files: int,
  read: int,
  removed: int,
  is_complete: bool,
  gap_count: int,
  gaps: list(codeGap),
  duration_ms: int,
});

export interface ChangesRequest {
  readonly run_id: string;
  /** The mark of an earlier answer. Without one, only a mark comes back. */
  readonly since?: string;
}

const changesRequest = object<ChangesRequest>({ run_id: contract("Id"), since: optional(str) });

export interface MovedFile {
  readonly path: string;
  /** `new`, `changed` or `gone`. */
  readonly fate: string;
}

const movedFile = object<MovedFile>({ path: str, fate: str });

export interface CodeChanges {
  readonly mark: string;
  /** False when nobody knows what has changed since then, or when it is too much for a list. Then anything can be different. */
  readonly is_known: boolean;
  readonly files: MovedFile[];
}

const codeChanges = object<CodeChanges>({ mark: str, is_known: bool, files: list(movedFile) });

export interface ImpactRequest {
  readonly run_id: string;
  readonly paths?: string[];
  readonly symbols?: string[];
  /** 1 or 2. */
  readonly hops: number;
  /** What these files had before a change. Whoever used something that the change took away is found only by it. */
  readonly before?: { path: string; text: string }[];
}

const impactRequest = object<ImpactRequest>({
  run_id: contract("Id"),
  paths: optional(list(str)),
  symbols: optional(list(str)),
  hops: int,
  before: optional(list(object<{ path: string; text: string }>({ path: str, text: str }))),
});

export interface SymbolPlace {
  readonly path: string;
  readonly symbol: string;
}

const symbolPlace = object<SymbolPlace>({ path: str, symbol: str });

export interface CodeUse {
  readonly path: string;
  /** Empty for code at the top of the file. */
  readonly symbol: string;
  readonly kind: string | null;
  readonly line: number;
  readonly hop: number;
  /** False for a guess by the name of a method. */
  readonly is_sure: boolean;
}

const codeUse = object<CodeUse>({
  path: str,
  symbol: str,
  kind: nullable(str),
  line: int,
  hop: int,
  is_sure: bool,
});

export interface CodeImpact {
  readonly asked: SymbolPlace[];
  readonly callers: CodeUse[];
  readonly tests: CodeUse[];
  readonly more_test_files: string[];
  /** False when something is not known that could belong here. */
  readonly is_complete: boolean;
  readonly gaps: CodeGap[];
  readonly gap_count: number;
  readonly is_cut: boolean;
}

const codeImpact = object<CodeImpact>({
  asked: list(symbolPlace),
  callers: list(codeUse),
  tests: list(codeUse),
  more_test_files: list(str),
  is_complete: bool,
  gaps: list(codeGap),
  gap_count: int,
  is_cut: bool,
});

export interface CodeSearch {
  readonly run_id: string;
  readonly text: string;
  readonly limit: number;
}

const codeSearch = object<CodeSearch>({ run_id: contract("Id"), text: str, limit: int });

export interface CodeSymbol {
  readonly path: string;
  readonly symbol: string;
  readonly kind: string;
  readonly line: number;
}

const codeSymbol = object<CodeSymbol>({ path: str, symbol: str, kind: str, line: int });

export interface CodeFound {
  readonly found: CodeSymbol[];
  /** The endings of all files that the index reads. */
  readonly reads: string[];
}

const codeFound = object<CodeFound>({ found: list(codeSymbol), reads: list(str) });

export interface ServerRequest {
  readonly run_id: string;
  /** As the owner named it in `config/code.json`. */
  readonly language: string;
}

const serverRequest = object<ServerRequest>({ run_id: contract("Id"), language: str });

export interface ServerOpened {
  readonly server_id: string;
  readonly language: string;
  /** The real folder of the project, as the server sees it. */
  readonly root: string;
}

const serverOpened = object<ServerOpened>({ server_id: str, language: str, root: str });

export interface ServerTalk {
  readonly run_id: string;
  readonly server_id: string;
  readonly send_hex?: string;
  /** Gets what it has said, and waits so long when that is nothing yet, at most 30,000. Without it nothing is taken. */
  readonly wait_ms?: number;
  /** Closes its input. Most servers end then, and the others a moment later. */
  readonly stop?: boolean;
}

const serverTalk = object<ServerTalk>({
  run_id: contract("Id"),
  server_id: str,
  send_hex: optional(str),
  wait_ms: optional(int),
  stop: optional(bool),
});

export interface ServerSaid {
  readonly data_hex: string;
  /** Nothing more will come, and `why` says the reason. */
  readonly has_ended: boolean;
  readonly why: string | null;
}

const serverSaid = object<ServerSaid>({ data_hex: str, has_ended: bool, why: nullable(str) });

export interface CodeMethods {
  "codeidx.build_graph": { params: CodeRun; result: CodeGraph };
  "codeidx.changes": { params: ChangesRequest; result: CodeChanges };
  "codeidx.impact": { params: ImpactRequest; result: CodeImpact };
  "codeidx.open_server": { params: ServerRequest; result: ServerOpened };
  "codeidx.propose_patch": { params: PatchRequest; result: PatchProposal };
  "codeidx.read": { params: LinesRequest; result: AnchoredLines };
  "codeidx.search": { params: CodeSearch; result: CodeFound };
  "codeidx.talk_server": { params: ServerTalk; result: ServerSaid };
}

export const codeSpecs: Specs<CodeMethods> = {
  "codeidx.build_graph": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "CodeRun", result: "CodeGraph" },
    params: codeRun,
    result: codeGraph,
  },
  "codeidx.changes": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ChangesRequest", result: "CodeChanges" },
    params: changesRequest,
    result: codeChanges,
  },
  "codeidx.impact": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ImpactRequest", result: "CodeImpact" },
    params: impactRequest,
    result: codeImpact,
  },
  "codeidx.open_server": {
    principals: SYSTEM,
    writes: true,
    repeat: "not_safe",
    types: { params: "ServerRequest", result: "ServerOpened" },
    params: serverRequest,
    result: serverOpened,
  },
  "codeidx.propose_patch": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "PatchRequest", result: "PatchProposal" },
    params: patchRequest,
    result: patchProposal,
  },
  "codeidx.read": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "LinesRequest", result: "AnchoredLines" },
    params: linesRequest,
    result: anchoredLines,
  },
  "codeidx.search": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "CodeSearch", result: "CodeFound" },
    params: codeSearch,
    result: codeFound,
  },
  "codeidx.talk_server": {
    principals: SYSTEM,
    writes: true,
    repeat: "not_safe",
    types: { params: "ServerTalk", result: "ServerSaid" },
    params: serverTalk,
    result: serverSaid,
  },
};
