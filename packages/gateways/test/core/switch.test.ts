/** A gateway surface is off unless the owner turns it on (plan §13). */
import { describe, expect, it } from "vitest";
import { switchOf } from "../../src/core/switch.ts";

describe("switchOf", () => {
  it("is off when nothing is set, and on only for true", () => {
    expect(switchOf(undefined)).toBe(false);
    expect(switchOf(false)).toBe(false);
    expect(switchOf(true)).toBe(true);
  });

  it("refuses anything that is not a boolean, so a string like 'yes' cannot turn a surface on", () => {
    for (const value of ["true", "yes", 1, null, {}]) {
      expect(() => switchOf(value)).toThrow(/ERR_SWITCH/);
    }
  });
});
