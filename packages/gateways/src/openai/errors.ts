/** Errors in the shape the OpenAI clients read: `{ "error": { message, type, param, code } }`. */
import { GatewayError } from "../core/errors.ts";

export interface ApiError {
  readonly status: number;
  readonly type: "invalid_request_error" | "server_error";
  readonly code: string;
  readonly message: string;
}

const KNOWN: Readonly<Record<string, Omit<ApiError, "message">>> = {
  ERR_HOST: { status: 403, type: "invalid_request_error", code: "forbidden" },
  ERR_ORIGIN: { status: 403, type: "invalid_request_error", code: "forbidden" },
  ERR_QUERY: { status: 400, type: "invalid_request_error", code: "query_not_allowed" },
  ERR_AUTH: { status: 401, type: "invalid_request_error", code: "invalid_api_key" },
  ERR_NOT_FOUND: { status: 404, type: "invalid_request_error", code: "not_found" },
  ERR_METHOD: { status: 405, type: "invalid_request_error", code: "method_not_allowed" },
  ERR_TOO_LARGE: { status: 413, type: "invalid_request_error", code: "request_too_large" },
  ERR_CONTENT_TYPE: { status: 415, type: "invalid_request_error", code: "unsupported_media_type" },
  ERR_BODY: { status: 400, type: "invalid_request_error", code: "invalid_json" },
  ERR_ARGUMENT: {
    status: 400,
    type: "invalid_request_error",
    code: "unrecognized_request_argument",
  },
  ERR_NOT_WIRED: { status: 501, type: "server_error", code: "not_implemented" },
  ERR_KERNEL_UNAVAILABLE: { status: 503, type: "server_error", code: "service_unavailable" },
};

/** Maps one of our errors to its HTTP status and body. An error we do not know is a bug, so it is not answered as a client error. */
export function apiErrorOf(error: unknown): ApiError | undefined {
  if (!(error instanceof GatewayError)) return undefined;
  const known = KNOWN[error.code];
  if (known === undefined) return undefined;
  return { ...known, message: error.message.replace(`${error.code}: `, "") };
}

export function errorBody(error: ApiError): string {
  return JSON.stringify({
    error: { message: error.message, type: error.type, param: null, code: error.code },
  });
}
