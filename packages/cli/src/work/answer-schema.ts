/**
 * `run --schema FILE` (plan H12): the last answer is JSON that fits a schema of the person, for a program that reads it. The schema goes to the
 * model with the other words of the person, and our own validator says whether the answer fits.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  type JsonValue,
  parseStrict,
  problems,
  type Schema,
  schemaProblem,
} from "@harness/protocol";
import type { AnswerForm } from "@harness/runtime";
import { UsageError } from "../errors.ts";

/** An object, because every answer has one meaning then, and because it can be extended. */
export type AnswerSchema = { readonly [name: string]: JsonValue };

/** It goes with every request, and stands in the record for whoever goes on with the run. */
const MOST_BYTES = 16 << 10;
/** The validator leaves these to whoever knows the values: a pattern of a stranger could need hours. */
const UNCHECKED = new Set([
  ...["pattern", "format", "patternProperties", "multipleOf", "uniqueItems", "contains", "if"],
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
  let text: string;
  try {
    text = await readFile(resolve(cwd, typed), "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw wrong(code === "ENOENT" ? "there is no such file" : `it cannot be read (${code})`);
  }
  if (Buffer.byteLength(text) > MOST_BYTES)
    throw wrong(`it is larger than ${MOST_BYTES >> 10} KiB, and it goes to the model each time`);
  let schema: JsonValue;
  try {
    schema = parseStrict(text);
  } catch {
    throw wrong("it is no JSON, or it has a name twice");
  }
  const why = schemaProblem(schema);
  if (why !== null) throw wrong(`it ${why.replace(" for its arguments", ", or is no object")}`);
  return { schema: schema as AnswerSchema, unchecked: [...new Set(uncheckedIn(schema))].sort() };
}

function uncheckedIn(part: JsonValue): string[] {
  if (Array.isArray(part)) return part.flatMap(uncheckedIn);
  if (typeof part !== "object" || part === null) return [];
  return Object.entries(part).flatMap(([name, value]) => {
    if (VALUES.has(name)) return [];
    if (NAMED.has(name)) return Object.values(value as AnswerSchema).flatMap(uncheckedIn);
    return [...(UNCHECKED.has(name) ? [name] : []), ...uncheckedIn(value)];
  });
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
    const found = problems(schema as Schema, value);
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
