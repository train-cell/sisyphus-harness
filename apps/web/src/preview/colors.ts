/**
 * Colors of code (plan H13 "highlight visible code lazily"). A parser is loaded when somebody sees a file of its language, and a file without
 * one stays as it is. The colors only help the eye: every sign of the text is there without them, and nothing depends on them.
 */
import type { Parser } from "@lezer/common";
import { highlightCode, tagHighlighter, tags } from "@lezer/highlight";
import { type RefObject, useEffect, useState } from "react";

/** A part of a line, and the look that it has. */
export type Piece = readonly [text: string, look: string];
export type Pieces = readonly Piece[];

const LOOKS = tagHighlighter([
  { tag: tags.comment, class: "text-muted italic" },
  { tag: tags.keyword, class: "text-amber" },
  { tag: tags.string, class: "text-secondary" },
  { tag: tags.heading, class: "font-semibold" },
]);

const script = (dialect: string) => async (): Promise<Parser> =>
  (await import("@lezer/javascript")).parser.configure({ dialect });
const LANGUAGES: Readonly<Record<string, () => Promise<Parser>>> = {
  js: script("jsx"),
  jsx: script("jsx"),
  mjs: script("jsx"),
  cjs: script("jsx"),
  ts: script("ts"),
  mts: script("ts"),
  cts: script("ts"),
  tsx: script("ts jsx"),
  py: async () => (await import("@lezer/python")).parser,
  rs: async () => (await import("@lezer/rust")).parser,
  json: async () => (await import("@lezer/json")).parser,
  css: async () => (await import("@lezer/css")).parser,
  html: async () => (await import("@lezer/html")).parser,
  htm: async () => (await import("@lezer/html")).parser,
  md: async () => (await import("@lezer/markdown")).parser,
  yaml: async () => (await import("@lezer/yaml")).parser,
  yml: async () => (await import("@lezer/yaml")).parser,
};

/** A longer text is read without colors, because they would hold the page for a moment that a person feels. */
const MOST_LETTERS = 300_000;

/** The lines in their parts. Each line has all of its signs, in their order. */
export function piecesOf(parser: Parser, lines: readonly string[]): readonly Pieces[] {
  const text = lines.join("\n");
  const found: Piece[][] = [[]];
  highlightCode(
    text,
    parser.parse(text),
    LOOKS,
    (part, look) => void found.at(-1)?.push([part, look]),
    () => void found.push([]),
  );
  return found;
}

export const languageOf = (path: string): (() => Promise<Parser>) | null =>
  LANGUAGES[/\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ""] ?? null;

/** True once a part of the page has come near the window. */
export function useSeen(place: RefObject<Element | null>): boolean {
  const [isSeen, setSeen] = useState(false);
  useEffect(() => {
    const one = place.current;
    if (one === null || isSeen) return;
    const observer = new IntersectionObserver(
      (all) => all.some(({ isIntersecting }) => isIntersecting) && setSeen(true),
      { rootMargin: "400px" },
    );
    observer.observe(one);
    return () => observer.disconnect();
  }, [place, isSeen]);
  return isSeen;
}

/**
 * The colors of these lines, or null as long as there are none. The lines are given as a person sees them, with what is invisible written out,
 * and they have to be the same array while they are the same lines.
 */
export function useColors(
  path: string,
  lines: readonly string[],
  isSeen: boolean,
): readonly Pieces[] | null {
  const [found, setFound] = useState<{
    readonly lines: readonly string[];
    readonly pieces: readonly Pieces[];
  } | null>(null);
  useEffect(() => {
    const load = languageOf(path);
    if (load === null || !isSeen) return;
    if (lines.reduce((sum, line) => sum + line.length, 0) > MOST_LETTERS) return;
    let isGone = false;
    load().then(
      (parser) => !isGone && setFound({ lines, pieces: piecesOf(parser, lines) }),
      // The text stands there already, so a person loses nothing but the colors.
      (error: unknown) => console.warn("the colors of this language cannot be loaded", error),
    );
    return () => {
      isGone = true;
    };
  }, [path, lines, isSeen]);
  return found?.lines === lines ? found.pieces : null;
}
