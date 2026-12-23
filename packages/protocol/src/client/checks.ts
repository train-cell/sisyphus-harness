/**
 * Small checkers for the parameters and answers of the methods. A checker returns the typed value or throws the
 * protocol's ContractError with the JSON pointer of the field. Contract types are checked by the generated schemas.
 */
import type { ContractTypes } from "../contracts.generated.ts";
import { decode } from "../decode.ts";
import { ContractError, type ErrorCode } from "../errors.ts";

export type Check<T> = (value: unknown, path: string) => T;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refuse(code: ErrorCode, path: string, message: string): never {
  throw new ContractError(code, path, message);
}

function missing(value: unknown, path: string): void {
  if (value === undefined) refuse("ERR_SCHEMA_REQUIRED", path, "is missing");
}

export const str: Check<string> = (value, path) => {
  missing(value, path);
  if (typeof value !== "string") refuse("ERR_SCHEMA_TYPE", path, "must be text");
  return value;
};

export const int: Check<number> = (value, path) => {
  missing(value, path);
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    refuse("ERR_SCHEMA_TYPE", path, "must be a whole number");
  }
  return value;
};

export const bool: Check<boolean> = (value, path) => {
  missing(value, path);
  if (typeof value !== "boolean") refuse("ERR_SCHEMA_TYPE", path, "must be true or false");
  return value;
};

export const literal =
  <T extends string | number | boolean>(expected: T): Check<T> =>
  (value, path) => {
    missing(value, path);
    if (value !== expected) refuse("ERR_SCHEMA_CONST", path, `must be ${String(expected)}`);
    return expected;
  };

export const list =
  <T>(item: Check<T>): Check<T[]> =>
  (value, path) => {
    missing(value, path);
    if (!Array.isArray(value)) refuse("ERR_SCHEMA_TYPE", path, "must be a list");
    return value.map((entry: unknown, index) => item(entry, `${path}/${index}`));
  };

/** A value of a generated contract type. The schema checks every rule of the type. */
export const contract =
  <K extends keyof ContractTypes>(name: K): Check<ContractTypes[K]> =>
  (value, path) => {
    try {
      return decode(name, value);
    } catch (error) {
      if (error instanceof ContractError)
        throw new ContractError(error.code, `${path}${error.path}`, error.message);
      throw error;
    }
  };

/** Marks a field that may be left out. Its value is then undefined, and the field is not set in the result. */
export const optional =
  <T>(check: Check<T>): Check<T | undefined> =>
  (value, path) =>
    value === undefined ? undefined : check(value, path);

export const nullable =
  <T>(check: Check<T>): Check<T | null> =>
  (value, path) =>
    value === null ? null : check(value, path);

/** Every field has a checker; an optional field's checker may also answer undefined. */
type Shape<T> = { [K in keyof T]-?: Check<T[K] | undefined> };

/**
 * An object with exactly the fields of its shape. `strict` refuses a field that the shape does not have, as the
 * kernel does for parameters. An answer is not strict: a later minor version may add fields.
 */
export function object<T extends object>(shape: Shape<T>, strict: boolean): Check<T> {
  return (value, path) => {
    if (!isRecord(value)) refuse("ERR_SCHEMA_TYPE", path, "must be an object");
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(shape)) {
      const check = shape[key as keyof T] as Check<unknown>;
      const item = value[key];
      const checked = check(item, `${path}/${key}`);
      if (checked !== undefined) out[key] = checked;
    }
    if (strict) {
      for (const key of Object.keys(value)) {
        if (!(key in shape))
          refuse("ERR_SCHEMA_UNKNOWN_FIELD", `${path}/${key}`, "is not a field of this method");
      }
    }
    return out as T;
  };
}
