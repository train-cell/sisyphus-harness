/**
 * The method table of the client against the kernel's own table. `harness-kernel --methods` prints every registered
 * method as JSON: method, principals, writes, command_id, params and result. The client's table must name the same
 * methods, in both directions, with the same principals, write flag and command_id, and must type the parameters and
 * the result of each. The output is compared as it is: a row whose params or result is missing fails. This test stays
 * red until the kernel prints that output.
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
  readonly params: unknown;
  readonly result: unknown;
}

function kernelRows(): KernelRow[] {
  const text = execFileSync(kernelBinary(), ["--methods"], { encoding: "utf8" });
  const rows = JSON.parse(text) as unknown;
  if (!Array.isArray(rows)) throw new Error("harness-kernel --methods does not print a JSON list");
  return rows as KernelRow[];
}

/** Read when a test runs, so that a kernel without the flag fails each test, not the file. */
function tableNamesOf(): MethodName[] {
  return (Object.keys(METHODS) as MethodName[]).sort();
}

describe("the client's method table against the kernel's", () => {
  it("names the same methods, in both directions", () => {
    const rows = kernelRows();
    const kernelNames = rows.map((row) => row.method).sort();
    const tableNames = tableNamesOf();
    const onlyKernel = kernelNames.filter((name) => !tableNames.includes(name as MethodName));
    const onlyTable = tableNames.filter((name) => !kernelNames.includes(name));
    expect({ onlyKernel, onlyTable }).toEqual({ onlyKernel: [], onlyTable: [] });
  });

  it("has the same principals and write flag for every method", () => {
    const rows = kernelRows();
    const mismatched = rows
      .filter((row) => (METHODS as Record<string, unknown>)[row.method] !== undefined)
      .map((row) => {
        const ours = METHODS[row.method as MethodName];
        return {
          method: row.method,
          principals: [...ours.principals].sort(),
          writes: ours.writes,
          kernel: { principals: [...row.principals].sort(), writes: row.writes },
        };
      })
      .filter(
        (row) =>
          JSON.stringify(row.principals) !== JSON.stringify(row.kernel.principals) ||
          row.writes !== row.kernel.writes,
      );
    expect(mismatched).toEqual([]);
  });

  it("takes a command_id exactly where the kernel says so", () => {
    const rows = kernelRows();
    const mismatched = rows
      .filter((row) => (METHODS as Record<string, unknown>)[row.method] !== undefined)
      .filter((row) => METHODS[row.method as MethodName].commandId !== row.command_id)
      .map((row) => row.method);
    expect(mismatched).toEqual([]);
  });

  it("describes the parameters and the result of every method, and the table types both", () => {
    const rows = kernelRows();
    const undescribed = rows
      .filter((row) => row.params === undefined || row.result === undefined)
      .map((row) => row.method);
    expect(undescribed).toEqual([]);
    for (const name of tableNamesOf()) {
      expect(typeof METHODS[name].params, name).toBe("function");
      expect(typeof METHODS[name].result, name).toBe("function");
    }
  });
});
