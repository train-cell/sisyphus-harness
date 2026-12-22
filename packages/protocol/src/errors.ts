/** Stable error codes and the error type of the contract validators (ADR 0001). */

/** Every code the three languages return. The same input gives the same code in all of them. */
export type ErrorCode =
  | "ERR_SCHEMA_TYPE"
  | "ERR_SCHEMA_REQUIRED"
  | "ERR_SCHEMA_UNKNOWN_FIELD"
  | "ERR_SCHEMA_CONST"
  | "ERR_SCHEMA_ENUM"
  | "ERR_SCHEMA_LENGTH"
  | "ERR_SCHEMA_PATTERN"
  | "ERR_SCHEMA_FORMAT"
  | "ERR_SCHEMA_RANGE"
  | "ERR_SCHEMA_ITEMS"
  | "ERR_SCHEMA_UNIQUE"
  | "ERR_SCHEMA_VARIANT"
  | "ERR_SCHEMA_DEPTH"
  | "ERR_UNKNOWN_TYPE"
  | "ERR_JSON_SYNTAX"
  | "ERR_JSON_DUPLICATE_KEY"
  | "ERR_JSON_NUMBER"
  | "ERR_JSON_DEPTH"
  | "ERR_JSON_UNICODE"
  | "ERR_JSON_SIZE"
  | "ERR_UNKNOWN_PERMISSION"
  | "ERR_UNKNOWN_ACTION"
  | "ERR_PROTOCOL_VERSION";

/** A value or a text is refused. `path` is a JSON pointer (RFC 6901), empty for the whole value. */
export class ContractError extends Error {
  readonly code: ErrorCode;
  readonly path: string;

  constructor(code: ErrorCode, path: string, message: string) {
    super(message);
    this.name = "ContractError";
    this.code = code;
    this.path = path;
  }
}
