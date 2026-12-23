/**
 * The method table of the client against the kernel's own table. `harness-kernel --methods` prints one JSON object:
 * `methods` (one row per registered method: principals, writes, command_id, repeat, params, result), `notifications`
 * and the envelopes and untyped answers. The client's table must name the same methods, in both directions, with the
 * same principals, write flags, command_id flags and repeat behaviour, and each row must carry its parameter and answer
 * types. These tests stay red until the kernel prints what they compare.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { METHODS, type MethodName } from "../../src/client/methods.ts";
import { kernelBinary } from "./support/real-kernel.ts";

interface KernelRow {
  readonly method: string;
  readonly principals: readonly string[];
  readonly writes: boolean;
  readonly command_id: boolean;
  readonly repeat?: string;
  readonly params: unknown;
  readonly result: unknown;
}

interface KernelTable {
  readonly methods: KernelRow[];
  readonly notifications: { readonly method: string }[];
}

function kernelTable(): KernelTable {
  const text = execFileSync(kernelBinary(), ["--methods"], { encoding: "utf8" });
  const table = JSON.parse(text) as unknown;
  if (typeof table !== "object" || table === null || !("methods" in table)) {
    throw new Error("harness-kernel --methods does not print an object with methods");
  }
  return table as KernelTable;
}

const ours = (name: string) => METHODS[name as MethodName];

describe("the client's method table against the kernel's", () => {
  it("names the same methods, in both directions", () => {
    const kernelNames = kernelTable()
      .methods.map((row) => row.method)
      .sort();
    const tableNames = (Object.keys(METHODS) as MethodName[]).sort();
    const onlyKernel = kernelNames.filter((name) => !tableNames.includes(name as MethodName));
    const onlyTable = tableNames.filter((name) => !kernelNames.includes(name));
    expect({ onlyKernel, onlyTable }).toEqual({ onlyKernel: [], onlyTable: [] });
  });

  it("has the same principals and write flag for every method", () => {
    const mismatched = kernelTable()
      .methods.filter((row) => ours(row.method) !== undefined)
      .filter((row) => {
        const mine = ours(row.method);
        return (
          JSON.stringify([...mine.principals].sort()) !==
            JSON.stringify([...row.principals].sort()) || mine.writes !== row.writes
        );
      })
      .map((row) => row.method);
    expect(mismatched).toEqual([]);
  });

  it("takes a command_id exactly where the kernel says so", () => {
    const mismatched = kernelTable()
      .methods.filter((row) => ours(row.method) !== undefined)
      .filter((row) => ours(row.method).commandId !== row.command_id)
      .map((row) => row.method);
    expect(mismatched).toEqual([]);
  });

  it("repeats a method exactly as the kernel says it repeats: command_id, same_key or not_safe", () => {
    const mismatched = kernelTable()
      .methods.filter((row) => ours(row.method) !== undefined)
      .filter((row) => ours(row.method).repeat !== row.repeat)
      .map(
        (row) => `${row.method}: kernel ${String(row.repeat)}, table ${ours(row.method).repeat}`,
      );
    expect(mismatched).toEqual([]);
  });

  it("gives every method a parameter type and an answer type, and the table types both", () => {
    const untyped = kernelTable()
      .methods.filter((row) => row.params === null || row.result === null)
      .map((row) => row.method);
    expect(untyped).toEqual([]);
    for (const name of Object.keys(METHODS)) {
      expect(typeof ours(name).params, name).toBe("function");
      expect(typeof ours(name).result, name).toBe("function");
    }
  });

  it("names the notifications the client reads, and no others", () => {
    const names = kernelTable()
      .notifications.map((note) => note.method)
      .sort();
    expect(names).toEqual(["kernel.keepalive", "run.event", "run.reset"]);
  });
});
