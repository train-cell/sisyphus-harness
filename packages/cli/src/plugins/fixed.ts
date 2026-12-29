/**
 * `--fixed FILE` (plan §10.3): what a newer version of a tool pack puts right. The kernel lets such a version change neither its tools nor its cases,
 * and everything in those goes right already. So whoever brings it names cases that go wrong now and right with it, in the form of the accepted
 * cases of a cases.json. The trial does them with both versions, so nobody has to believe the file.
 */
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

export interface FixedCase {
  readonly input: { readonly tool: string; readonly args: object };
  readonly answer: unknown;
}

/** More than anybody writes by hand, and what one read of a file may take. */
const LARGEST = 1024 * 1024;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCase = (value: unknown): value is FixedCase =>
  isObject(value) &&
  Object.hasOwn(value, "answer") &&
  isObject(value.input) &&
  typeof value.input.tool === "string" &&
  isObject(value.input.args);

/** The cases of the file, which is a list of them or has them under `positive`. Null: it is no such file. */
export function fixedIn(cwd: string, typed: string): readonly FixedCase[] | null {
  try {
    const place = resolve(cwd, typed);
    const about = statSync(place);
    if (!about.isFile() || about.size > LARGEST) return null;
    const read: unknown = JSON.parse(readFileSync(place, "utf8"));
    const cases = isObject(read) ? read.positive : read;
    if (!Array.isArray(cases) || cases.length === 0 || !cases.every(isCase)) return null;
    return cases.map(({ input: { tool, args }, answer }) => ({ input: { tool, args }, answer }));
  } catch {
    // intentionally ignored: a file that is not there or no JSON is no such file, and the command says what one is.
    return null;
  }
}
