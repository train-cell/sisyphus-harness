/** Token counts and the tokenizers of local models (token_count.rs, plan H6). */
import type { ContractTypes } from "../../contracts.generated.ts";
import { bool, contract, int, list, nullable, object, oneOf, optional, str } from "../checks.ts";
import { type Specs, SYSTEM } from "./shape.ts";

type TextClass = ContractTypes["TextClass"];

/** What the comparison with the counts of the server said. Only `passed` makes a profile exact. */
export const PARITY = [
  "not_tested",
  "passed",
  "incomplete",
  "template_mismatch",
  "corrected",
  "wrong_tokenizer",
] as const;

export interface TokenizerReport {
  readonly profile: ContractTypes["TokenizerProfile"];
  readonly parity: (typeof PARITY)[number];
  /** The mean error is above three percent, so somebody has to look for the reason. */
  readonly needs_diagnosis: boolean;
}

/** A whole prompt as the server got it, with the tokens that the server reported. */
export interface ParitySample {
  readonly text_class: TextClass;
  readonly input: string;
  readonly tokens: number;
}

/** What a stored output is (filters/mod.rs). */
export const OUTPUT_FORMATS = [
  "pytest",
  "vitest",
  "cargo",
  "go",
  "compiler",
  "trace",
  "diff",
  "json",
  "log",
  "text",
] as const;

/** A stored output within a room. The whole of it stays behind its digest. */
export interface ShortOutput {
  readonly format: (typeof OUTPUT_FORMATS)[number];
  readonly text: string;
  readonly is_whole: boolean;
  readonly lines: number;
  readonly shown: number;
  readonly left_out: readonly { readonly what: string; readonly count: number }[];
}

export interface TokenMethods {
  "tokenizer.compress_tool_output": {
    params: { run_id: string; sha256: string; room: number };
    result: ShortOutput;
  };
  "tokenizer.count": {
    params: {
      profile_id?: string | null;
      text: string;
      serialized?: boolean;
      text_class?: TextClass | null;
    };
    result: ContractTypes["TokenCount"];
  };
  "tokenizer.discover_local": {
    params: { root: string; model_id?: string | null; samples?: ParitySample[] };
    result: { profiles: TokenizerReport[]; skipped: { path: string; reason: string }[] };
  };
  "tokenizer.list_profiles": {
    params: { model_id?: string | null };
    result: { profiles: TokenizerReport[] };
  };
}

const report = object<TokenizerReport>({
  profile: contract("TokenizerProfile"),
  parity: oneOf(...PARITY),
  needs_diagnosis: bool,
});

const READ = { principals: SYSTEM, writes: false, repeat: "none" } as const;

export const tokenSpecs: Specs<TokenMethods> = {
  "tokenizer.compress_tool_output": {
    ...READ,
    types: { params: "OutputRequest", result: "ShortOutput" },
    params: object<TokenMethods["tokenizer.compress_tool_output"]["params"]>({
      run_id: str,
      sha256: str,
      room: int,
    }),
    result: object<ShortOutput>({
      format: oneOf(...OUTPUT_FORMATS),
      text: str,
      is_whole: bool,
      lines: int,
      shown: int,
      left_out: list(object<{ what: string; count: number }>({ what: str, count: int })),
    }),
  },
  "tokenizer.count": {
    ...READ,
    types: { params: "CountRequest", result: "TokenCount" },
    params: object<TokenMethods["tokenizer.count"]["params"]>({
      profile_id: optional(nullable(str)),
      text: str,
      serialized: optional(bool),
      text_class: optional(nullable(contract("TextClass"))),
    }),
    result: contract("TokenCount"),
  },
  "tokenizer.discover_local": {
    ...READ,
    types: { params: "DiscoverRequest", result: "TokenizerDiscovery" },
    params: object<TokenMethods["tokenizer.discover_local"]["params"]>({
      root: str,
      model_id: optional(nullable(str)),
      samples: optional(
        list(object<ParitySample>({ text_class: contract("TextClass"), input: str, tokens: int })),
      ),
    }),
    result: object<TokenMethods["tokenizer.discover_local"]["result"]>({
      profiles: list(report),
      skipped: list(object<{ path: string; reason: string }>({ path: str, reason: str })),
    }),
  },
  "tokenizer.list_profiles": {
    ...READ,
    types: { params: "ProfilesOfModel", result: "TokenizerProfileList" },
    params: object<TokenMethods["tokenizer.list_profiles"]["params"]>({
      model_id: optional(nullable(str)),
    }),
    result: object<TokenMethods["tokenizer.list_profiles"]["result"]>({ profiles: list(report) }),
  },
};
