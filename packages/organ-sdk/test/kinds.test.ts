import { describe, expect, it } from "vitest";
import {
  KERNEL_KIND,
  KIND_FLOOR,
  ORGAN_KINDS,
  PERMISSION_NAMES,
  RIGHT_RAISES,
} from "../src/index.ts";

describe("kinds", () => {
  it("the eight kinds come from the generated schema", () => {
    expect(ORGAN_KINDS).toEqual([
      "skill_hook",
      "tokenizer",
      "toolpack",
      "automation",
      "gateway",
      "backend",
      "surface",
      "memory_context",
    ]);
  });

  it("every kind has a floor and a kernel kind", () => {
    for (const kind of ORGAN_KINDS) {
      expect(KIND_FLOOR[kind]).toBeDefined();
      expect(KERNEL_KIND[kind]).toBeDefined();
    }
  });

  it("a gateway, a backend and a surface are code inside the host, so Ring 1", () => {
    expect(KIND_FLOOR.gateway).toBe("ring_1");
    expect(KIND_FLOOR.backend).toBe("ring_1");
    expect(KIND_FLOOR.surface).toBe("ring_1");
  });

  it("every permission of the schema is decided, and the ones that act outside raise the ring", () => {
    expect(PERMISSION_NAMES).toHaveLength(18);
    expect(RIGHT_RAISES.process_exec).toBe(true);
    expect(RIGHT_RAISES.fs_read).toBe(false);
  });
});
