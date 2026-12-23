/**
 * Small checkers for the parameters and answers of the methods. A checker returns the typed value or throws the
 * protocol's ContractError with the JSON pointer of the field. Contract types are checked by the generated schemas.
 *
 * Every checker carries `desc`: its description as plain JSON. The description file of the method table is made from
 * these, and the Python client reads that file, so a checker and its description cannot drift apart.
 */
import type { ContractTypes } from "../contracts.generated.ts";
import { decode } from "../decode.ts";
import { ContractError, type ErrorCode } from "../errors.ts";
import type { JsonValue } from "../reader.ts";
import { definitions } from "../schema.ts";
import { validate } from "../validate.ts";

/** What a checker accepts, as plain JSON. */
export type Desc =
  | { readonly t: "str" | "int" | "num" | "bool" | "json" | "never" }
  | { readonly t: "lit"; readonly v: string | number | boolean }
  | { readonly t: "enum"; readonly v: readonly string[] }
  | { readonly t: "list"; readonly of: Desc }
  | { readonly t: "tuple"; readonly items: readonly Desc[] }
  | { readonly t: "contract"; readonly name: string }
  /** The command envelope of a write: `keeps` says the inner contract names command_id, so the kernel keeps it. */
  | { readonly t: "command"; readonly of: Desc; readonly keeps: boolean }
  | { readonly t: "optional"; readonly of: Desc }
  | { readonly t: "nullable"; readonly of: Desc }
  | { readonly t: "object"; readonly fields: Readonly<Record<string, Desc>> };

export type Check<T> = {
  (value: unknown, path: string): T;
  readonly desc: Desc;
};

function described<T>(desc: Desc, check: (value: unknown, path: string) => T): Check<T> {
  return Object.assign(check, { desc });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refuse(code: ErrorCode, path: string, message: string): never {
  throw new ContractError(code, path, message);
}

function missing(value: unknown, path: string): void {
  if (value === undefined) refuse("ERR_SCHEMA_REQUIRED", path, "is missing");
}

export const str = described<string>({ t: "str" }, (value, path) => {
  missing(value, path);
  if (typeof value !== "string") refuse("ERR_SCHEMA_TYPE", path, "must be text");
  return value;
});

export const int = described<number>({ t: "int" }, (value, path) => {
  missing(value, path);
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    refuse("ERR_SCHEMA_TYPE", path, "must be a whole number");
  }
  return value;
});

/** Any finite JSON number. */
export const num = described<number>({ t: "num" }, (value, path) => {
  missing(value, path);
  if (typeof value !== "number" || !Number.isFinite(value)) {
    refuse("ERR_SCHEMA_TYPE", path, "must be a number");
  }
  return value;
});

export const bool = described<boolean>({ t: "bool" }, (value, path) => {
  missing(value, path);
  if (typeof value !== "boolean") refuse("ERR_SCHEMA_TYPE", path, "must be true or false");
  return value;
});

export const literal = <T extends string | number | boolean>(expected: T): Check<T> =>
  described<T>({ t: "lit", v: expected }, (value, path) => {
    missing(value, path);
    if (value !== expected) refuse("ERR_SCHEMA_CONST", path, `must be ${String(expected)}`);
    return expected;
  });

/** One of a fixed set of strings: an enumeration of the contract, as the kernel checks it. */
export const oneOf = <T extends string>(...allowed: readonly T[]): Check<T> =>
  described<T>({ t: "enum", v: allowed }, (value, path) => {
    missing(value, path);
    if (typeof value === "string" && (allowed as readonly string[]).includes(value)) {
      return value as T;
    }
    refuse("ERR_SCHEMA_ENUM", path, `must be one of ${allowed.join(", ")}`);
  });

export const list = <T>(item: Check<T>): Check<T[]> =>
  described<T[]>({ t: "list", of: item.desc }, (value, path) => {
    missing(value, path);
    if (!Array.isArray(value)) refuse("ERR_SCHEMA_TYPE", path, "must be a list");
    return value.map((entry: unknown, index) => item(entry, `${path}/${index}`));
  });

/** A list of exactly these items, in this order: `[outcome, class, count]` and the like. */
export function tuple<T extends unknown[]>(...items: { [I in keyof T]: Check<T[I]> }): Check<T> {
  const parts = items as readonly Check<unknown>[];
  return described<T>({ t: "tuple", items: parts.map((part) => part.desc) }, (value, path) => {
    missing(value, path);
    if (!Array.isArray(value) || value.length !== parts.length) {
      refuse("ERR_SCHEMA_TYPE", path, `must be a list of ${parts.length} members`);
    }
    return parts.map((part, index) => part(value[index], `${path}/${index}`)) as unknown as T;
  });
}

/** A value of a generated contract type. The schema checks every rule of the type, and refuses unknown fields. */
export const contract = <K extends keyof ContractTypes>(name: K): Check<ContractTypes[K]> =>
  described<ContractTypes[K]>({ t: "contract", name }, (value, path) => {
    try {
      return decode(name, value);
    } catch (error) {
      if (error instanceof ContractError) {
        throw new ContractError(error.code, `${path}${error.path}`, error.message);
      }
      throw error;
    }
  });

/** Marks a field that may be left out. Its value is then undefined, and the field is not set in the result. */
export const optional = <T>(check: Check<T>): Check<T | undefined> =>
  described<T | undefined>({ t: "optional", of: check.desc }, (value, path) =>
    value === undefined ? undefined : check(value, path),
  );

export const nullable = <T>(check: Check<T>): Check<T | null> =>
  described<T | null>({ t: "nullable", of: check.desc }, (value, path) =>
    value === null ? null : check(value, path),
  );

/** Every field has a checker; an optional field's checker may also answer undefined. */
type Shape<T> = { [K in keyof T]-?: Check<T[K] | undefined> };

/**
 * An object with exactly the fields of its shape, in parameters and in answers alike: a key that the shape does not
 * have is refused with ERR_SCHEMA_UNKNOWN_FIELD. A later kernel that adds a member changes the table first.
 */
export function object<T extends object>(shape: Shape<T>): Check<T> {
  const fields: Record<string, Desc> = {};
  for (const [key, check] of Object.entries(shape) as [string, Check<unknown>][]) {
    fields[key] = check.desc;
  }
  return described<T>({ t: "object", fields }, (value, path) => {
    if (!isRecord(value)) refuse("ERR_SCHEMA_TYPE", path, "must be an object");
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(shape)) {
      const check = shape[key as keyof T] as Check<unknown>;
      const checked = check(value[key], `${path}/${key}`);
      if (checked !== undefined) out[key] = checked;
    }
    for (const key of Object.keys(value)) {
      if (!(key in shape)) {
        refuse("ERR_SCHEMA_UNKNOWN_FIELD", `${path}/${key}`, "is not a field of this method");
      }
    }
    return out as T;
  });
}

/** Any JSON value, for a field whose content the kernel does not describe further: no undefined, no NaN, no class. */
export const anyJson: Check<JsonValue> = described<JsonValue>({ t: "json" }, (value, path) => {
  missing(value, path);
  checkJson(value, path, 0);
  return value as JsonValue;
});

const JSON_DEPTH = 64;

function checkJson(value: unknown, path: string, depth: number): void {
  if (depth > JSON_DEPTH) refuse("ERR_SCHEMA_RANGE", path, "is nested too deeply");
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) refuse("ERR_SCHEMA_TYPE", path, "must be a finite number");
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item: unknown, index) => {
      checkJson(item, `${path}/${index}`, depth + 1);
    });
    return;
  }
  if (typeof value === "object") {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      refuse("ERR_SCHEMA_TYPE", path, "must be a plain JSON object");
    }
    for (const [key, item] of Object.entries(value)) {
      checkJson(item, `${path}/${key}`, depth + 1);
    }
    return;
  }
  refuse("ERR_SCHEMA_TYPE", path, "must be JSON");
}

/** A method that never answers: every answer it could send is refused. */
export const never = described<never>({ t: "never" }, (_value, path) =>
  refuse("ERR_SCHEMA_TYPE", path, "this method never answers with a result"),
);

/**
 * A write's `command_id`: the envelope of the call, not a member of its type. The kernel takes it out before it checks
 * the rest of the parameters, and so does this checker. The value is sent as it was given.
 */
export function withCommandId<T>(inner: Check<T>): Check<T> {
  // The kernel puts command_id back before it checks a contract that names one (run.cancel); for every other
  // parameter type it takes the ID out first. The client follows the same rule, so both sides check the same value.
  const keeps = namesCommandId(inner.desc);
  return described<T>({ t: "command", of: inner.desc, keeps }, (value, path) => {
    if (isRecord(value) && "command_id" in value) {
      const { command_id: id, ...rest } = value;
      const problem = validate("Id", id);
      if (problem !== null) {
        throw new ContractError(problem.code, `${path}/command_id${problem.path}`, problem.message);
      }
      inner(keeps ? value : rest, path);
    } else {
      inner(value, path);
    }
    return value as T;
  });
}

/** Whether a contract names command_id among its members. */
function namesCommandId(desc: Desc): boolean {
  if (desc.t !== "contract") return false;
  const node = definitions().get(desc.name) as
    | { readonly properties?: Record<string, unknown> }
    | undefined;
  return node?.properties !== undefined && "command_id" in node.properties;
}
