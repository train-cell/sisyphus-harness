/**
 * Fault points: a named place in a program where a test can make the process die with SIGKILL
 * (plan §11.3, H11). Nothing happens unless HARNESS_FAULT names the point, as `name` for the first time
 * or `name:N` for the N-th time. Other languages follow the same protocol: see docs/guides/TESTKIT.md.
 */
import { appendFileSync } from "node:fs";
import { TestkitError } from "../errors.ts";

export const FAULT_VARIABLE = "HARNESS_FAULT";
export const MARKER_VARIABLE = "HARNESS_FAULT_MARKER";
const NAME = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const registry = new Map<string, string>();
const counts = new Map<string, number>();

/** Registers a point. A program names its points once, when it starts. */
export function defineFaultPoint(name: string, description: string): void {
  if (!NAME.test(name))
    throw new TestkitError(
      "ERR_FAULT_NAME",
      "a fault point name is lower-case words joined by . or -",
    );
  if (description.trim().length === 0)
    throw new TestkitError("ERR_FAULT_NAME", "a fault point needs a description");
  registry.set(name, description);
}

export function listFaultPoints(): string[] {
  return [...registry.keys()].sort();
}

/** The name and the occurrence that HARNESS_FAULT asks for. Anything else is refused, not ignored. */
export function parseFaultSpec(spec: string): { name: string; occurrence: number } {
  const match = /^([a-z][a-z0-9]*(?:[.-][a-z0-9]+)*)(?::([1-9][0-9]{0,5}))?$/.exec(spec);
  if (match === null || match[1] === undefined) {
    throw new TestkitError(
      "ERR_FAULT_SPEC",
      "HARNESS_FAULT must be a point name, or name:N with N from 1",
    );
  }
  return { name: match[1], occurrence: match[2] === undefined ? 1 : Number(match[2]) };
}

/** Passes here unless the variable names this point and this occurrence. Then the process dies. */
export function faultPoint(name: string): void {
  if (!registry.has(name)) {
    throw new TestkitError(
      "ERR_FAULT_UNKNOWN",
      `the fault point ${name} was not defined with defineFaultPoint`,
    );
  }
  const spec = process.env[FAULT_VARIABLE];
  if (spec === undefined || spec === "") return;
  const wanted = parseFaultSpec(spec);
  if (wanted.name !== name) return;
  const seen = (counts.get(name) ?? 0) + 1;
  counts.set(name, seen);
  if (seen !== wanted.occurrence) return;
  const marker = process.env[MARKER_VARIABLE];
  if (marker !== undefined && marker !== "") {
    // The proof that the process died here. It is written before the signal, which cannot be caught.
    appendFileSync(marker, `${JSON.stringify({ fault: name, count: seen, pid: process.pid })}\n`);
  }
  process.kill(process.pid, "SIGKILL");
  throw new TestkitError("ERR_FAULT_NOT_KILLED", `the process did not stop at ${name}`);
}
