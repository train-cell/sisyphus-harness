/** The flags of this package: all off, one by one on, and only as a switch (plan 5.4, 4 rule 6). */
import { describe, expect, it } from "vitest";
import { CONTEXT_FLAGS, type ContextFlag, ContextFlags } from "../src/flags.ts";
import { flagRow } from "./support/session.ts";

const names = Object.keys(CONTEXT_FLAGS) as ContextFlag[];

describe("the flags", () => {
  it("are off without a row", () => {
    const off = names.map((name) => flagRow(CONTEXT_FLAGS[name].flag_id, false));
    for (const flags of [ContextFlags.allOff(), new ContextFlags("m", off)]) {
      expect(names.filter((name) => flags.isOn(name))).toEqual([]);
    }
  });

  it.each(names)("%s goes on alone, for one model or for all", (name) => {
    const { flag_id } = CONTEXT_FLAGS[name];
    const all = new ContextFlags("m", [flagRow(flag_id, true)]);
    expect(names.filter((other) => all.isOn(other))).toEqual([name]);
    // The row of the model counts more than the one for every model.
    const own = [flagRow(flag_id, true), flagRow(flag_id, false, "m")];
    expect(new ContextFlags("m", own).isOn(name)).toBe(false);
    expect(new ContextFlags("other", own).isOn(name)).toBe(true);
  });

  it("refuse a value that is no switch", () => {
    const row = {
      ...flagRow("context.compaction", true),
      value: { kind: "number" as const, value: 1 },
    };
    expect(() => new ContextFlags("*", [row])).toThrow(/on or off/);
  });
});
