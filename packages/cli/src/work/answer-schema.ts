/**
 * `run --schema FILE` (plan H12): the last answer is JSON that fits a schema of the person, for a program that reads it. The schema goes to the
 * model with the other words of the person, and our own validator says whether the answer fits.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createContext, Script } from "node:vm";
import {
  type JsonValue,
  type Measure,
  parseStrict,
  problems,
  type Schema,
  schemaProblem,
} from "@harness/protocol";
import type { AnswerForm } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import { lettersIn } from "../io.ts";

/** An object, because every answer has one meaning then, and because it can be extended. */
export type AnswerSchema = { readonly [name: string]: JsonValue };

/** It goes with every request, and stands in the record for whoever goes on with the run. */
const MOST_BYTES = 16 << 10;
/** Nobody here measures these. What `format` means is another thing for each program that reads it. */
const UNCHECKED = new Set([
  ...["format", "patternProperties", "multipleOf", "uniqueItems", "contains", "if"],
  ...["propertyNames", "dependentRequired", "dependentSchemas", "unevaluatedProperties"],
  ...["unevaluatedItems", "contentEncoding", "contentMediaType", "$dynamicRef"],
]);
/** Below these stand names and values of the person, and no words of a schema. */
const NAMED = new Set(["properties", "$defs", "definitions"]);
const VALUES = new Set(["const", "enum", "default", "examples", "required"]);

export interface FoundSchema {
  readonly schema: AnswerSchema;
  /** Words of the schema that nothing here measures. */
  readonly unchecked: readonly string[];
}

export async function readAnswerSchema(cwd: string, typed: string): Promise<FoundSchema> {
  const wrong = (why: string) => new UsageError(`--schema ${typed}: ${why}`);
  let bytes: Buffer;
  try {
    bytes = await readFile(resolve(cwd, typed));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw wrong(code === "ENOENT" ? "there is no such file" : `it cannot be read (${code})`);
  }
  if (bytes.length > MOST_BYTES)
    throw wrong(`it is larger than ${MOST_BYTES >> 10} KiB, and it goes to the model each time`);
  const text = lettersIn(bytes, `the file of --schema, ${typed},`);
  let schema: JsonValue;
  try {
    schema = parseStrict(text);
  } catch {
    throw wrong("it is no JSON, or it has a name twice");
  }
  const why = schemaProblem(schema);
  if (why !== null) throw wrong(`it ${why.replace(" for its arguments", ", or is no object")}`);
  const words = wordsIn(schema);
  for (const [name, value] of words)
    if (name === "pattern" && (typeof value !== "string" || flagsOf(value) === null))
      throw wrong(`it has a pattern that cannot be read: ${oneLine(String(value), 200)}`);
  const unchecked = words.map(([name]) => name).filter((name) => UNCHECKED.has(name));
  return { schema: schema as AnswerSchema, unchecked: [...new Set(unchecked)].sort() };
}

/** Every word of the schema with its value, and no name of the person. */
function wordsIn(part: JsonValue): (readonly [string, JsonValue])[] {
  if (Array.isArray(part)) return part.flatMap(wordsIn);
  if (typeof part !== "object" || part === null) return [];
  return Object.entries(part).flatMap(([name, value]) => {
    if (VALUES.has(name)) return [];
    if (NAMED.has(name)) return Object.values(value as AnswerSchema).flatMap(wordsIn);
    return [[name, value] as const, ...wordsIn(value)];
  });
}

/** As the standard reads it, or as older programs do. Null when nobody can. */
function flagsOf(pattern: string): "u" | "" | null {
  for (const flags of ["u", ""] as const)
    try {
      new RegExp(pattern, flags);
      return flags;
    } catch {
      // intentionally ignored: the next way to read it, or none
    }
  return null;
}

/** For all patterns of one answer. One can be written so that it needs hours for a short text, and only in a room of its own can it be stopped. */
const PATTERNS_MS = 1_000;
const room = createContext(Object.create(null) as { p: string; f: string; t: string });
const looks = new Script("new RegExp(p, f).test(t)");

function patterns(): Measure {
  let left = PATTERNS_MS;
  const fits = (pattern: string, text: string): boolean | null => {
    if (left <= 0) return null;
    const began = performance.now();
    Object.assign(room, { p: pattern, f: flagsOf(pattern) ?? "", t: text });
    try {
      return looks.runInContext(room, { timeout: Math.ceil(left) }) as boolean;
    } catch {
      // intentionally ignored: it is no word about the text, but nobody can say that it fits
      return null;
    } finally {
      left -= performance.now() - began;
    }
  };
  return ({ pattern }, value) => {
    if (typeof pattern !== "string" || typeof value !== "string") return null;
    const answer = fits(pattern, value);
    if (answer === null) return "has a pattern that needs too long";
    return answer ? null : `does not fit the pattern ${oneLine(pattern, 200)}`;
  };
}

/** What stands at the front of a request, with the other words of the person. */
export const schemaWords = (
  schema: AnswerSchema,
): { readonly path: string; readonly text: string } => ({
  path: "(the form of the last answer, asked for by the user)",
  text: `Work as usual. A program reads your last answer, so that one is a single JSON value that fits this JSON Schema: no words before or after it, and no code fence.
${JSON.stringify(schema)}`,
});

export const formOf = (schema: AnswerSchema): AnswerForm => ({
  problemIn(answer) {
    let value: JsonValue;
    try {
      value = parseStrict(answer);
    } catch {
      return "the answer: is not one JSON value, or has a name twice. No other words and no code fence may stand beside it";
    }
    const found = problems(schema as Schema, value, patterns());
    return found.length === 0
      ? null
      : found
          .map((line) =>
            line
              .replace(/^the arguments:/, "the answer:")
              .replace("known argument", "known member"),
          )
          .join("\n");
  },
});
