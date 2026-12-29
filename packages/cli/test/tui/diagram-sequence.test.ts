/** Sequence diagrams of a model as text. */
import { describe, expect, it } from "vitest";
import { cells } from "../../src/show/look.ts";
import { diagramOf } from "../../src/tui/diagram/diagram.ts";

const picture = (text: string): string => text.replace(/^\n|\n$/g, "");
const TALK = `sequenceDiagram
  participant U as Χρήστης
  participant K as Kernel
  U->>C: run
  C->>+K: May this happen once?
  loop every turn
    C->>C: asks the model
    alt it is refused
      K--xC: no
    end
  end
  Note over C,K: the record has it
  K-)U: done`;

const EXPECTED = `
 ┌─────────┐  ┌────────┐                ┌───┐
 │ Χρήστης │  │ Kernel │                │ C │
 └────┬────┘  └───┬────┘                └─┬─┘
      │           │                       │
      │                run                │
      ├───────────┼──────────────────────▶│
      │           │                       │
      │           │ May this happen once? │
      │           │◀──────────────────────┤
      │           │                       │
── loop every turn ────────────────────────────────────────────
      │           │                       │
      │           │                       ├──┐ asks the model
      │           │                       │◀─┘
      │           │                       │
── alt it is refused ──────────────────────────────────────────
      │           │                       │
      │           │          no           │
      │           ├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄x│
      │           │                       │
── end of alt ─────────────────────────────────────────────────
      │           │                       │
── end of loop ────────────────────────────────────────────────
      │           │                       │
      │          ┌┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┐
      │          ┆    the record has it    ┆
      │          └┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘
      │           │                       │
      │   done    │                       │
      │◀──────────┤                       │
      │           │                       │`;

describe("a sequence", () => {
  it("has who takes part side by side in their order, and time goes down", () => {
    expect((diagramOf(TALK, 72) ?? []).join("\n")).toBe(picture(EXPECTED));
  });

  it("numbers its messages, has notes beside a line, and a line without a head", () => {
    const lines = diagramOf(
      "sequenceDiagram\n autonumber\n Alice->Bob: Hi\n Bob-->>Alice: Great!\n Note left of Alice: waits\n Note right of Bob: works",
      72,
    );
    const text = (lines ?? []).join("\n");
    expect(text).toMatch(/1\. Hi/);
    expect(text).toMatch(/├─+┤/);
    expect(text).toMatch(/2\. Great!/);
    expect(text).toMatch(/◀┄+┤/);
    expect(text).toMatch(/┆ waits ┆ │/);
    expect(text).toMatch(/│ ┆ works ┆/);
  });

  it("breaks its words so that it fits into a narrow screen, and is not drawn where it cannot", () => {
    const source =
      "sequenceDiagram\n A->>B: a message with so many words that no small screen has them in one line\n B-->>A: ok";
    for (const width of [36, 50, 76]) {
      const lines = diagramOf(source, width) ?? [];
      expect(lines.length).toBeGreaterThan(5);
      for (const line of lines) expect(cells(line)).toBeLessThanOrEqual(width);
      expect(lines.join(" ").replace(/[│\s]+/g, " ")).toContain(
        "a message with so many words that",
      );
    }
    expect(diagramOf(source, 14)).toBeNull();
    expect(diagramOf(TALK, 30)).toBeNull();
  });

  it("has the whole words of a frame, also when the people stand close together", () => {
    const source =
      "sequenceDiagram\n U->>S: ask\n alt the password is right and the account is open\n S-->>U: yes\n else it is wrong\n S-->>U: no\n end";
    const wide = (diagramOf(source, 78) ?? []).join("\n");
    expect(wide).toContain("── alt the password is right and the account is open ──");
    expect(wide).toContain("── else it is wrong ──");
    expect(wide).toContain("── end of alt ──");
    const narrow = diagramOf(source, 24) ?? [];
    for (const line of narrow) expect(cells(line)).toBeLessThanOrEqual(24);
    expect(narrow.join(" ").replace(/[│─\s]+/g, " ")).toContain(
      "alt the password is right and the account is open",
    );
  });

  it.each([
    ["people", 13, 1],
    ["steps", 2, 151],
  ])("stays as it is written when it has more %s than anybody reads", (_name, people, steps) => {
    const who = Array.from({ length: people }, (_, nth) => `participant P${nth}`);
    const said = Array<string>(steps).fill("P0->>P1: a");
    const source = (more: readonly string[]) => ["sequenceDiagram", ...more].join("\n");
    expect(diagramOf(source([...who, ...said]), 1_000)).toBeNull();
    expect(diagramOf(source([...who.slice(0, 12), ...said.slice(0, 150)]), 1_000)).not.toBeNull();
  });

  it.each([
    ["a frame without an end", "loop x\n A->>B: y"],
    ["an end without a frame", "A->>B: y\n end"],
    ["a box around people", "box Purple\n A->>B: y\n end"],
    ["a line that nobody understands", "A->>B: y\n create participant C"],
    ["nobody", "autonumber"],
  ])("stays as it is written when it has %s", (_name, body) => {
    expect(diagramOf(`sequenceDiagram\n ${body}`, 78)).toBeNull();
  });
});
