/** Diagrams, and the plain text that stands for whatever cannot be drawn. */
import type { Mermaid } from "mermaid";
import { clean } from "./clean.ts";
import type { FrameWords } from "./words.ts";

declare global {
  /** Only in a frame whose text has a diagram: the server puts the program in front of this one. */
  var mermaid: Mermaid | undefined;
}

/** A text with more diagrams than this shows the rest as text. */
const MOST = 30;
let count = 0;

export const isDiagram = (code: Element): boolean => code.classList.contains("language-mermaid");

const colorOf = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/**
 * A diagram can ask for other settings, for example for words that are a page of their own. Not one of them is its to choose. The program
 * lets a diagram name every setting that stands anywhere in its own list, also one level higher, so all of these names are closed.
 */
function namesIn(settings: object): string[] {
  return Object.entries(settings).flatMap(([name, value]) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? [name, ...namesIn(value)]
      : [name],
  );
}

function prepared(): Mermaid {
  const program = globalThis.mermaid;
  if (program === undefined) throw new Error("the program for diagrams is missing");
  if (count > 0) return program;
  program.initialize({
    secure: namesIn(program.mermaidAPI.defaultConfig),
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    suppressErrorRendering: true,
    maxTextSize: 50_000,
    maxEdges: 500,
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, sans-serif",
    theme: "base",
    themeVariables: {
      darkMode: document.documentElement.dataset.theme === "dark",
      background: colorOf("--bg-canvas"),
      primaryColor: colorOf("--bg-elevated"),
      primaryTextColor: colorOf("--text-primary"),
      primaryBorderColor: colorOf("--accent-amber"),
      secondaryColor: colorOf("--bg-surface"),
      tertiaryColor: colorOf("--bg-surface"),
      lineColor: colorOf("--text-secondary"),
      textColor: colorOf("--text-primary"),
    },
  });
  return program;
}

/** A diagram with its text below it, so that everybody can read what it says. A wrong one is its text alone. */
export async function draw(source: string, words: FrameWords): Promise<HTMLElement> {
  const figure = document.createElement("figure");
  try {
    if (count >= MOST) throw new Error("there are too many diagrams");
    const program = prepared();
    count += 1;
    const asked = Object.keys((await program.parse(source)).config);
    if (asked.length > 0) throw new Error(`it asks for settings: ${asked.join(", ")}`);
    const { svg } = await program.render(`diagram-${count}`, source);
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = words.source;
    details.append(summary, textOf(source));
    figure.append(clean(svg, "svg", words), details);
  } catch (error) {
    // Whoever has written the diagram wants to know where its mistake is.
    const why = error instanceof Error ? (error.message.split("\n")[0] ?? "") : "";
    figure.replaceChildren(noteOf(`${words.broken} ${why}`.trim()), textOf(source));
  }
  return figure;
}

export function textOf(text: string): HTMLElement {
  const place = document.createElement("pre");
  place.textContent = text;
  return place;
}

export function noteOf(text: string): HTMLElement {
  const note = document.createElement("p");
  note.className = "note";
  note.setAttribute("role", "note");
  note.textContent = text;
  return note;
}
