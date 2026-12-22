/**
 * Command `node packages/protocol/src/contract-check-cli.ts`: checks JSON lines from standard input.
 *
 * Each line is `{"type": "Name", "value": ...}` or `{"type": "Name", "text": "<JSON text>"}`. The output
 * is one line per line: `{"canonical_sha256": "...", "ok": true}` or `{"code": "...", "ok": false, "path": "..."}`.
 * Blank lines (only space, tab and carriage return) are skipped. Invalid UTF-8 is ERR_JSON_UNICODE.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { canonicalJson, canonicalSha256 } from "./canonical.ts";
import { ContractError } from "./errors.ts";
import { parseStrict } from "./reader.ts";
import { definitions } from "./schema.ts";
import { validate } from "./validate.ts";

// A byte order mark stays in the text, so the reader refuses it like the other two languages.
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The result line of one input line. */
export function checkLine(line: Uint8Array): string {
  let text: string;
  try {
    text = UTF8.decode(line);
  } catch {
    return failure("ERR_JSON_UNICODE", "");
  }
  try {
    return result(check(text));
  } catch (error) {
    if (error instanceof ContractError) return failure(error.code, error.path);
    throw error;
  }
}

/** The result lines of all input lines, in order. Blank lines are skipped. */
export function run(input: Uint8Array): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let index = 0; index <= input.length; index += 1) {
    if (index === input.length || input[index] === 0x0a) {
      const line = input.subarray(start, index);
      if (!line.every((byte) => byte === 0x20 || byte === 0x09 || byte === 0x0d)) {
        lines.push(checkLine(line));
      }
      start = index + 1;
    }
  }
  return lines;
}

function check(line: string): string {
  const envelope = parseStrict(line);
  if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) {
    throw new ContractError("ERR_SCHEMA_TYPE", "", "the line must be an object");
  }
  if (!Object.hasOwn(envelope, "type")) {
    throw new ContractError("ERR_SCHEMA_REQUIRED", "", "type is missing");
  }
  const name = envelope.type;
  if (typeof name !== "string") {
    throw new ContractError("ERR_SCHEMA_TYPE", "/type", "a text is expected");
  }
  if (Object.hasOwn(envelope, "value") === Object.hasOwn(envelope, "text")) {
    throw new ContractError("ERR_SCHEMA_REQUIRED", "", "give exactly one of value and text");
  }
  if (!definitions().has(name)) {
    throw new ContractError("ERR_UNKNOWN_TYPE", "", `there is no type ${name}`);
  }
  let value: unknown;
  if (Object.hasOwn(envelope, "text")) {
    const text = envelope.text;
    if (typeof text !== "string") {
      throw new ContractError("ERR_SCHEMA_TYPE", "/text", "a text is expected");
    }
    value = parseStrict(text);
  } else {
    value = envelope.value;
  }
  const refused = validate(name, value);
  if (refused !== null) throw refused;
  return canonicalSha256(value);
}

function result(digest: string): string {
  return canonicalJson({ ok: true, canonical_sha256: digest });
}

function failure(code: string, path: string): string {
  return canonicalJson({ ok: false, code, path });
}

function main(): void {
  const input = readFileSync(0);
  const lines = run(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
  process.stdout.write(lines.map((line) => `${line}\n`).join(""));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
