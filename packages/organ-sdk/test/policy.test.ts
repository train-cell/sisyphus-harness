/** The kind policy comes from H3: each kind is delivered in the rings of its row. A scope is given exactly or refused with a sentence. */
import { describe, expect, it } from "vitest";
import { checkKindRing, KIND_RINGS, ORGAN_KINDS, OrganError, scopeProblem } from "../src/index.ts";

/** The table of H3, written out here so that a change of the SDK's table is a change of this test too. */
const H3 = {
  skill_hook: ["ring_2a", "ring_2b"],
  tokenizer: ["ring_2a", "ring_2b", "ring_1"],
  toolpack: ["ring_2b", "ring_1"],
  automation: ["ring_2b"],
  gateway: ["ring_1"],
  backend: ["ring_1"],
  surface: ["ring_1"],
  memory_context: ["ring_2a", "ring_1"],
};

function codeOf(action: () => void): string | undefined {
  try {
    action();
    return undefined;
  } catch (error) {
    return error instanceof OrganError ? error.code : "not an OrganError";
  }
}

describe("kind policy from H3", () => {
  it("has the rings of the H3 table for every kind, and no other", () => {
    expect(ORGAN_KINDS.slice().sort()).toEqual(Object.keys(H3).sort());
    for (const kind of ORGAN_KINDS) expect(KIND_RINGS[kind]).toEqual(H3[kind]);
  });

  it("accepts each ring of the table and refuses the others with ERR_RING_NOT_ALLOWED", () => {
    for (const kind of ORGAN_KINDS) {
      for (const ring of ["ring_2a", "ring_2b", "ring_1"] as const) {
        const expected = H3[kind].includes(ring) ? undefined : "ERR_RING_NOT_ALLOWED";
        expect(codeOf(() => checkKindRing(kind, ring))).toBe(expected);
      }
    }
  });

  it("does not forbid a program to a script kind: a lifecycle hook, a tokenizer script and a CLI command may run", () => {
    expect(codeOf(() => checkKindRing("skill_hook", "ring_2b"))).toBeUndefined();
    expect(codeOf(() => checkKindRing("tokenizer", "ring_2b"))).toBeUndefined();
    expect(codeOf(() => checkKindRing("surface", "ring_1"))).toBeUndefined();
  });
});

describe("scopes", () => {
  it("gives the whole project for a file right and refuses a narrower folder with a sentence", () => {
    expect(scopeProblem("fs_write", ["."], [])).toBeNull();
    expect(scopeProblem("fs_write", ["notes/"], [])).toContain("whole project only");
  });

  it("gives a program only when the program is a file of the plugin", () => {
    expect(scopeProblem("process_exec", ["entry.mjs"], ["entry.mjs"])).toBeNull();
    expect(scopeProblem("process_exec", ["other.mjs"], ["entry.mjs"])).toContain(
      "not a program of the plugin",
    );
  });

  it("refuses network_connect with any scope, because the sandbox cannot give one host", () => {
    expect(scopeProblem("network_connect", ["example.com"], [])).toContain(
      "cannot yet give network_connect",
    );
    expect(scopeProblem("network_connect", ["."], [])).toContain("cannot yet give network_connect");
  });

  it("gives a kernel-checked right only for the whole of it", () => {
    expect(scopeProblem("gateway_send", ["."], [])).toBeNull();
    expect(scopeProblem("gateway_send", ["chat-1"], [])).toContain(
      "cannot yet check a narrower scope",
    );
  });
});
