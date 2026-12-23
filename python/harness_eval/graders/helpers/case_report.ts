// Reports what came out of one call of the judged code, as one line of text.
//
// This file stands next to `cases.ts` while it runs. The grader reads the lines after the program
// has ended and compares them in its own process. Nothing here knows a right value.
import { writeSync } from "node:fs";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const BUILT_IN = [Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError];

function plainNumber(value: number): Json {
  if (Object.is(value, -0)) return { $number: "-0" };
  return Number.isFinite(value) ? value : { $number: String(value) };
}

function plainObject(value: object, kind: unknown): Json {
  const keys = Reflect.ownKeys(value);
  const isPlain = kind === Object.prototype || kind === null;
  if (!isPlain || !keys.every((key) => typeof key === "string" && !key.startsWith("$"))) {
    return { $type: String(value.constructor?.name ?? "object") };
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
}

// The value as JSON. Each kind stays recognizable, and an object of a class of its own shows only
// the name of the class, which equals no expected value.
function plain(value: unknown): Json {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return plainNumber(value);
  if (value === undefined) return { $undefined: true };
  if (typeof value === "bigint") return { $bigint: String(value) };
  if (typeof value !== "object") return { $type: typeof value };
  const kind = Object.getPrototypeOf(value);
  if (Array.isArray(value) && kind === Array.prototype) {
    return Array.from({ length: value.length }, (_, index) =>
      index in value ? plain(value[index]) : { $hole: true },
    );
  }
  if (value instanceof Date && kind === Date.prototype) return { $date: value.toJSON() };
  if (value instanceof Map && kind === Map.prototype) {
    return { $map: [...value].map((pair) => pair.map(plain)) };
  }
  if (value instanceof Set && kind === Set.prototype) return { $set: [...value].map(plain) };
  return plainObject(value, kind);
}

// An endless value is reported as its type too. It is no error of the call.
function told(value: unknown): Json {
  try {
    return plain(value);
  } catch {
    return { $type: `unreadable ${typeof value}` };
  }
}

// The class of an error and what it is built on. A class with a borrowed name says so.
function names(error: unknown): string[] {
  if (!(error instanceof Error)) return [`$${typeof error}`];
  const found: string[] = [];
  for (let kind = error.constructor; kind?.name; kind = Object.getPrototypeOf(kind)) {
    const isOwn = BUILT_IN.some((known) => known.name === kind.name && known !== kind);
    found.push(isOwn ? `own ${kind.name}` : kind.name);
  }
  return found;
}

function say(claim: Json): void {
  // On a line of its own, because the judged code may print too.
  let rest = new TextEncoder().encode(`\ncase: ${JSON.stringify(claim)}\n`);
  while (rest.length > 0) {
    try {
      rest = rest.subarray(writeSync(1, rest));
    } catch (error) {
      if ((error as { code?: string }).code !== "EAGAIN") throw error;
    }
  }
}

/** Call it, and report its value or its error under this name. Use it as `await report(...)`. */
export async function report(name: string, call: () => unknown): Promise<void> {
  let value: unknown;
  let isLater = false;
  try {
    value = call();
    isLater = value instanceof Promise;
    if (isLater) value = await value;
  } catch (error) {
    say({ name, raises: names(error) });
    return;
  }
  say({ name, value: isLater ? { $promise: told(value) } : told(value) });
}
