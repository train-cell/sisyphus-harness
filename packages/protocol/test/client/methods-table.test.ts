/**
 * The client's method table against the kernel's own table. `harness-kernel --methods` prints one JSON object: `methods`
 * (one row per registered method: principals, writes, repeat, the names of its parameter and answer types), `shapes`
 * (the members of the types that are not contracts) and `notifications`. The table must name the same methods, in both
 * directions, with the same principals, write flag, repeat rule and type names; each shape's members must be the table's
 * fields; each contract name must be the table's contract; and a write that takes a command ID must carry it as an
 * envelope member.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import type { Desc } from "../../src/client/checks.ts";
import { METHODS, type MethodName } from "../../src/client/methods.ts";
import { definitions } from "../../src/schema.ts";
import { kernelBinary } from "./support/real-kernel.ts";

interface KernelRow {
  readonly method: string;
  readonly principals: readonly string[];
  readonly writes: boolean;
  readonly repeat: string | null;
  readonly params: string | null;
  readonly result: string;
}

interface KernelTable {
  readonly methods: KernelRow[];
  readonly shapes: { readonly name: string; readonly members: Record<string, string> }[];
  readonly notifications: { readonly method: string; readonly type: string | null }[];
}

function kernelTable(): KernelTable {
  const text = execFileSync(kernelBinary(), ["--methods"], { encoding: "utf8" });
  const table = JSON.parse(text) as unknown;
  if (typeof table !== "object" || table === null || !("methods" in table)) {
    throw new Error("harness-kernel --methods does not print an object with methods");
  }
  return table as KernelTable;
}

/** The description without its wrappers: the command envelope, optional, nullable and list. */
function core(desc: Desc): Desc {
  let current: Desc = desc;
  for (;;) {
    if (current.t === "command" || current.t === "optional" || current.t === "nullable") {
      current = current.of;
    } else if (current.t === "list") {
      current = current.of;
    } else {
      return current;
    }
  }
}

const PRIMITIVE_KIND: Record<string, Desc["t"]> = {
  string: "str",
  integer: "int",
  boolean: "bool",
  number: "num",
};

/** The name of a kernel type without its nullable mark or brackets: `[IdeaCard]` and `IdeaCard|null` are IdeaCard. */
function baseName(kernelType: string): string {
  return kernelType.replace(/\|null$/, "").replace(/^\[(.*)\]$/, "$1");
}

const table = (name: string) => METHODS[name as MethodName];
const kernelNames = (): string[] =>
  kernelTable()
    .methods.map((row) => row.method)
    .sort();

describe("the client's method table against the kernel's", () => {
  it("names the same methods, in both directions", () => {
    const kernel = kernelNames();
    const ours = (Object.keys(METHODS) as MethodName[]).sort();
    expect({
      onlyKernel: kernel.filter((name) => !ours.includes(name as MethodName)),
      onlyTable: ours.filter((name) => !kernel.includes(name)),
    }).toEqual({ onlyKernel: [], onlyTable: [] });
  });

  it("has the same principals and write flag for every method", () => {
    const mismatched = kernelTable()
      .methods.filter((row) => {
        const mine = table(row.method);
        return (
          mine === undefined ||
          JSON.stringify([...mine.principals].sort()) !==
            JSON.stringify([...row.principals].sort()) ||
          mine.writes !== row.writes
        );
      })
      .map((row) => row.method);
    expect(mismatched).toEqual([]);
  });

  it("repeats a method exactly as the kernel says: command_id, same_key, not_safe, or none for a read", () => {
    const mismatched = kernelTable()
      .methods.filter((row) => (row.repeat ?? "none") !== table(row.method)?.repeat)
      .map(
        (row) =>
          `${row.method}: kernel ${row.repeat ?? "none"}, table ${table(row.method)?.repeat}`,
      );
    expect(mismatched).toEqual([]);
  });

  it("names the same parameter and answer types for every method", () => {
    const mismatched = kernelTable()
      .methods.filter((row) => {
        const types = table(row.method)?.types;
        return types?.params !== row.params || types?.result !== row.result;
      })
      .map((row) => row.method);
    expect(mismatched).toEqual([]);
  });

  it("checks the members of every shape the kernel names: the table has the same fields", () => {
    const shapes = new Map(kernelTable().shapes.map((shape) => [shape.name, shape.members]));
    const mismatched: string[] = [];
    for (const row of kernelTable().methods) {
      for (const [side, kernelType] of [
        ["params", row.params],
        ["result", row.result],
      ] as const) {
        if (kernelType === null || kernelType === "none") continue;
        const members = shapes.get(baseName(kernelType));
        if (members === undefined) continue;
        const desc = core(
          side === "params" ? table(row.method).params.desc : table(row.method).result.desc,
        );
        const ours = desc.t === "object" ? Object.keys(desc.fields) : null;
        const want = Object.keys(members).filter((key) => key !== "command_id");
        const have = (ours ?? []).filter((key) => key !== "command_id");
        if (
          ours === null ||
          JSON.stringify([...want].sort()) !== JSON.stringify([...have].sort())
        ) {
          mismatched.push(`${row.method} ${side} ${kernelType}`);
        }
      }
    }
    expect(mismatched).toEqual([]);
  });

  it("checks that every contract the kernel names is the table's contract", () => {
    const shapes = new Set(kernelTable().shapes.map((shape) => shape.name));
    const mismatched: string[] = [];
    for (const row of kernelTable().methods) {
      for (const [side, kernelType] of [
        ["params", row.params],
        ["result", row.result],
      ] as const) {
        if (kernelType === null || kernelType === "none" || shapes.has(baseName(kernelType)))
          continue;
        const desc = core(
          side === "params" ? table(row.method).params.desc : table(row.method).result.desc,
        );
        if (!definitions().has(baseName(kernelType))) {
          // Not a contract: a primitive such as string or integer, which the table states as that kind.
          if (desc.t !== PRIMITIVE_KIND[baseName(kernelType)])
            mismatched.push(`${row.method} ${side} ${kernelType}`);
          continue;
        }
        if (desc.t !== "contract" || desc.name !== baseName(kernelType)) {
          mismatched.push(`${row.method} ${side} ${kernelType}`);
        }
      }
    }
    expect(mismatched).toEqual([]);
  });

  it("wraps the parameters of every write that takes a command ID or a key in its envelope, and no other", () => {
    const mismatched = kernelTable()
      .methods.filter((row) => {
        const wrapped = table(row.method).params.desc.t === "command";
        return wrapped !== (row.repeat === "command_id" || row.repeat === "same_key");
      })
      .map((row) => row.method);
    expect(mismatched).toEqual([]);
  });

  it("names the notifications the client reads, and no others", () => {
    const names = kernelTable()
      .notifications.map((note) => note.method)
      .sort();
    expect(names).toEqual(["kernel.keepalive", "run.event", "run.reset"]);
  });
});
