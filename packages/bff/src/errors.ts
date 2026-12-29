/** Failures as the page gets them: a stable code, words that are safe to show, and whether it helps to try again. */
import { ContractError, KernelError } from "@harness/protocol";
import type { ApiFailure, Retry } from "./wire.ts";

type Status = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 421 | 426 | 429 | 500 | 501 | 503 | 504;

export class ApiError extends Error {
  readonly status: Status;
  readonly code: string;
  readonly retry: Retry;

  constructor(status: Status, code: string, message: string, retry: Retry = "never") {
    super(message);
    this.status = status;
    this.code = code;
    this.retry = retry;
  }
}

export const notFound = () => new ApiError(404, "ERR_NOT_FOUND", "there is no such thing here");
export const badRequest = (message: string) => new ApiError(400, "ERR_INVALID_REQUEST", message);

/** The first pattern that fits the code of the kernel counts. */
const STATUS: readonly (readonly [RegExp, Status])[] = [
  [/^ERR_NOT_FOUND$/, 404],
  [/^ERR_(?:DENIED|PAUSED|FOLDER_UNTRUSTED|PATH_|RING)/, 403],
  [
    /^ERR_(?:STALE|COMMAND_CONFLICT|INVALID_TRANSITION|APPROVAL|RECONCILE|NEEDS_REVIEW|HUMAN_DRIFT|WORKER_ALIVE|SKILL_PINNED|HOOK_CONFIG|MCP_FILE|FILE_UNWRITABLE|EXISTS|IN_USE)/,
    409,
  ],
  [/^ERR_BUDGET/, 409],
  [/^ERR_TOO_MANY/, 429],
  [
    /^ERR_(?:SCHEMA_(?!TOO_NEW)|CONTRACT|JSON|INVALID|USAGE|NO_MODEL|SETTINGS|INPUT|MCP_SETTINGS|MESSAGE)/,
    400,
  ],
  [/^ERR_(?:DEADLINE|TIMEOUT)$/, 504],
  [
    /^ERR_(?:KERNEL_NOT_RUNNING|CONNECT|CONNECTION_LOST|CLOSED|UNAVAILABLE|LOW_DISK|LOCKED|MEMORY_PROGRAM)/,
    503,
  ],
];

const CODE = /^ERR_[A-Z0-9_]{1,60}$/;

/** Any error as one that the page may read. What nobody expected says only that it happened: its words could name anything. */
export function apiErrorOf(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const { code } = (error ?? {}) as { code?: unknown };
  if (typeof code !== "string" || !CODE.test(code) || !(error instanceof Error))
    return new ApiError(500, "ERR_INTERNAL", "something went wrong in the server");
  if (error instanceof KernelError) {
    const isUnknown = error.outcome === "unknown_outcome";
    const status = STATUS.find(([pattern]) => pattern.test(error.code))?.[1] ?? 500;
    // Nobody knows whether it was done. So the page looks at how things stand, and never sends it blindly again.
    return isUnknown
      ? new ApiError(504, error.code, "no answer came, so it is not known yet", "after_reconcile")
      : new ApiError(status, error.code, error.message, error.retry);
  }
  if (error instanceof ContractError)
    return new ApiError(400, error.code, `the request is refused: ${error.message}`);
  const status = STATUS.find(([pattern]) => pattern.test(code))?.[1] ?? 500;
  return new ApiError(
    status,
    code,
    status === 500 ? "something went wrong in the server" : error.message,
  );
}

export const failureOf = (error: unknown): ApiFailure => {
  const { code, message, retry } = apiErrorOf(error);
  return { code, message, retry };
};
