/** Where in an answer a diagram is drawn. The words that the model wrote stay what they are: only the screen shows the drawing. */
import { describe, expect, it } from "vitest";
import { Diagrams } from "../../src/tui/diagram/diagram.ts";
import { Transcript } from "../../src/tui/screen/transcript.ts";
import type { Details } from "../../src/tui/settings.ts";
import { themeOf } from "../../src/tui/theme.ts";
import { View } from "../../src/tui/view.ts";

const FLOW = "graph LR\n A[one] --> B[two]";
const fenced = (body: string, fence = "```") => `${fence}mermaid\n${body}\n${fence}`;
const HEAD = "▶";
const shown = (text: string, width = 78) => new Diagrams().in(text, width);

describe("a diagram within an answer", () => {
  it("is drawn in its own fences, and everything around it stays letter by letter", () => {
    const text = `Πρώτα:\n\n${fenced(FLOW)}\n\nand then\n${fenced(FLOW, "~~~~")}\nend`;
    const lines = shown(text).split("\n");
    expect(lines.filter((line) => line.includes(HEAD))).toHaveLength(2);
    expect(lines.filter((line) => !/[│┌└]/.test(line))).toEqual([
      ...["Πρώτα:", "", "```mermaid", "```", "", "and then", "~~~~mermaid", "~~~~", "end"],
    ]);
  });

  it.each([
    ["is still being written", `\`\`\`mermaid\n${FLOW}\n`],
    ["is written in another language", `\`\`\`ts\n${FLOW}\n\`\`\``],
    ["stands in a block of another kind", `mermaid:\n\`\`\`text\n${FLOW}\n\`\`\``],
    ["is within a longer fence that has no end yet", `\`\`\`\`md\n${fenced(FLOW)}\n`],
    ["is an example within a longer fence", `\`\`\`\`md\n${fenced(FLOW)}\n\`\`\`\``],
    [
      "stands in a list, where nobody knows its room",
      `- a\n\n  ${fenced(FLOW).replaceAll("\n", "\n  ")}`,
    ],
    ["is of another kind", fenced("pie\n title x")],
    ["does not fit", fenced(`graph LR\n A[${"wide".repeat(4)}] --> B`), 12],
    ["has words that would end its fence", fenced("graph TD\n A --`````````--> B")],
  ])("stays as it is written when it %s", (_name, text, width = 78) => {
    expect(shown(text, width)).toBe(text);
  });
});

describe("the conversation on the screen", () => {
  const screen = (text: string) => {
    const view = new View();
    view.blocks.push({ kind: "text", text, isOpen: false, id: 1, rev: 1 });
    const theme = (width: number) => themeOf({ width, colors: "none" });
    const transcript = new Transcript({ view, theme, start: () => [] });
    return (width: number, details: Details = "less") => {
      view.details = details;
      return transcript.render(width).join("\n");
    };
  };

  it("shows the drawing in every width that has room for it, and the words of the model with /details more", () => {
    const at = screen(fenced("graph LR\n A[first one] --> B[second one] --> C[third one]"));
    expect(at(80)).toContain("│ first one │──▶│ second one │──▶│ third one │");
    // Down, because there is no room to the right.
    expect(at(40)).toContain("▼");
    expect(at(40)).not.toContain("-->");
    expect(at(14)).toContain("-->");
    expect(at(80)).toContain(HEAD);
    expect(at(80, "more")).toContain("A[first one] --> B[second one]");
    expect(at(80, "more")).not.toContain(HEAD);
  });
});
