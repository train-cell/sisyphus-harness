/** Token counts and the tokenizers of local models (token_count.rs, plan H6). */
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
import { type Specs, SYSTEM, WORKER } from "./shape.ts";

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

/** Exactly one model, as it was when its provider counted. Another version or quantization can count in another way. */
export interface CalibratedModel {
  readonly provider_id: string;
  readonly model_id: string;
  readonly model_version: string;
  /** Null when the server does not say it. */
  readonly quantization: string | null;
}

/** Why the plain guess counts, although the switch may be on (growth.rs). */
export const NOT_CALIBRATED = [
  "exact",
  "too_few",
  "too_soon",
  "disagree",
  "not_better",
  "above_bound",
  "drifted",
  "refused",
  "switched_off",
] as const;

/** What was learned about a model without a tokenizer file, and whether anybody counts with it (plan H3, H6). */
export interface TokenizerDrift {
  readonly provider_id: string;
  readonly model_id: string;
  /** Of the newest request that was counted. Null without any. */
  readonly model_version: string | null;
  readonly quantization: string | null;
  /** The requests that say something: the same one many times is one. */
  readonly pairs: number;
  /** The mean error of the plain guess and of the correction, on the requests that judge. */
  readonly error_before_pct: number | null;
  readonly error_after_pct: number | null;
  /** How far the bound lies above the count. */
  readonly margin_pct: number | null;
  readonly is_ready: boolean;
  /** By the row for this model, or else by the one for every model. No measurement decides about this switch. */
  readonly is_switched_on: boolean;
  readonly in_use: boolean;
  readonly why: (typeof NOT_CALIBRATED)[number] | null;
  /** How often in the last 30 days a better count would have helped. It is only said: nothing is switched on by it. */
  readonly worth_it: number;
  readonly worth: {
    /** A request filled more than 80 % of its window, and the plain guess was wrong by more than 10 %. */
    readonly near_full: number;
    /** The provider refused a request as too long. */
    readonly refused: number;
    /** A conversation was shortened although more than 10 % less was in use than the guess said. */
    readonly too_early: number;
  };
}

/** A request that the run has sent to a server on this computer without the kernel. It is weighed, and nothing of it is kept. */
export interface RequestSent {
  readonly run_id: string;
  /** The reservation of `guards.reserve` that was made for it. With its settlement comes the number of the provider. */
  readonly entry_id: string;
  readonly provider: string;
  readonly model_id: string;
  /** Exactly the text that the server has got. */
  readonly body: string;
  /** The beginning of an answer that refused the request. */
  readonly refusal?: string | null;
}

export interface TokenMethods {
  "tokenizer.calibrate_drift": {
    params: { provider_id: string; model_id: string };
    result: TokenizerDrift;
  };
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
      /** Sent when the switch `tokenizer.calibrated` is on in the run that asks. */
      calibrated?: CalibratedModel | null;
    };
    result: ContractTypes["TokenCount"];
  };
  "tokenizer.discover_local": {
    params: { root: string; model_id?: string | null; samples?: ParitySample[] };
    result: { profiles: TokenizerReport[]; skipped: { path: string; reason: string }[] };
  };
  /** Only the worker of the run may say it. */
  "tokenizer.weigh_request": { params: RequestSent; result: { is_weighed: boolean } };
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
  "tokenizer.calibrate_drift": {
    ...READ,
    types: { params: "ModelName", result: "TokenizerDrift" },
    params: object<TokenMethods["tokenizer.calibrate_drift"]["params"]>({
      provider_id: str,
      model_id: str,
    }),
    result: object<TokenizerDrift>({
      provider_id: str,
      model_id: str,
      model_version: nullable(str),
      quantization: nullable(str),
      pairs: int,
      error_before_pct: nullable(num),
      error_after_pct: nullable(num),
      margin_pct: nullable(num),
      is_ready: bool,
      is_switched_on: bool,
      in_use: bool,
      why: nullable(oneOf(...NOT_CALIBRATED)),
      worth_it: int,
      worth: object<TokenizerDrift["worth"]>({ near_full: int, refused: int, too_early: int }),
    }),
  },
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
      calibrated: optional(
        nullable(
          object<CalibratedModel>({
            provider_id: str,
            model_id: str,
            model_version: str,
            quantization: nullable(str),
          }),
        ),
      ),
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
  "tokenizer.weigh_request": {
    ...{ principals: WORKER, writes: false, repeat: "none" },
    types: { params: "RequestSent", result: "RequestWeighed" },
    params: object<RequestSent>({
      run_id: contract("Id"),
      entry_id: contract("Id"),
      provider: str,
      model_id: str,
      body: str,
      refusal: optional(nullable(str)),
    }),
    result: object<{ is_weighed: boolean }>({ is_weighed: bool }),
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
