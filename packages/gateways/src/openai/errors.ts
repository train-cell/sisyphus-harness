/** Errors in the shape that the clients of the OpenAI API read: `{ "error": { message, type, param, code } }`. */
import type { ServerResponse } from "node:http";
import { GatewayError } from "../core/errors.ts";
import { sendJson } from "../core/listen.ts";

export interface ApiErrorParts {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  /** Where in the request the mistake is, for example `messages[1].content`. */
  readonly param?: string;
  /** Work has begun already. A client that asks once more by itself would do it twice, so it is told not to. */
  readonly hasBegun?: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly param: string | null;
  readonly hasBegun: boolean;

  constructor({ status, code, message, param, hasBegun }: ApiErrorParts) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.param = param ?? null;
    this.hasBegun = hasBegun ?? false;
  }

  get type(): string {
    if (this.status === 429) return this.code === "insufficient_quota" ? this.code : "requests";
    return this.status >= 500 ? "server_error" : "invalid_request_error";
  }

  get body(): { readonly error: Readonly<Record<string, string | null>> } {
    const { message, type, param, code } = this;
    return { error: { message, type, param, code } };
  }
}

/** What the shared parts refuse, in the words of this API. */
const SHARED: Readonly<Record<string, readonly [status: number, code: string]>> = {
  ERR_HEADER_TWICE: [400, "invalid_header"],
  ERR_CONTENT_TYPE: [415, "unsupported_media_type"],
  ERR_TOO_LARGE: [413, "request_too_large"],
  ERR_BODY: [400, "invalid_json"],
};

/** Undefined for an error that is ours: the door writes it down and answers 500. */
export function asApiError(error: unknown): ApiError | undefined {
  if (error instanceof ApiError) return error;
  if (!(error instanceof GatewayError)) return undefined;
  const known = SHARED[error.code];
  if (known === undefined) return undefined;
  const [status, code] = known;
  return new ApiError({ status, code, message: error.message.replace(`${error.code}: `, "") });
}

export function sendError(response: ServerResponse, error: ApiError): void {
  sendJson(response, error.status, error.body, {
    // The official clients try a 5xx and a 429 again by themselves, unless the server says this.
    ...(error.hasBegun ? { "x-should-retry": "false" } : {}),
    ...(error.status === 401 ? { "www-authenticate": "Bearer" } : {}),
  });
}

export const wrongArgument = (param: string, message: string): ApiError =>
  new ApiError({ status: 400, code: "invalid_value", message, param });
