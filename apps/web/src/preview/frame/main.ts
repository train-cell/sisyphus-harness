/**
 * The program inside of the frame of a preview (plan H13 "Trust in previews"). The server puts it into the document of the frame, together
 * with the text, and it is the only program that runs there. The text is taken apart in a document that loads nothing, whatever could act is
 * taken out, and only the rest is shown. It has no way to speak to the page around it, and it needs none.
 */
import type { FrameWish } from "@harness/bff/wire";
import { marked } from "marked";
import tokens from "../../theme/tokens.css?inline";
import { clean } from "./clean.ts";
import { draw, isDiagram, noteOf, textOf } from "./draw.ts";
import own from "./frame.css?inline";
import { type FrameWords, WORDS } from "./words.ts";

async function shown(wish: FrameWish, words: FrameWords): Promise<Node> {
  const { kind, text } = wish;
  if (kind === "picture") return picture(text, wish.name ?? words.ofPage, words);
  if (kind === "mermaid") return draw(text, words);
  if (kind !== "markdown") return clean(text, kind, words);
  const fragment = clean(marked.parse(text, { async: false }), kind, words);
  for (const code of [...fragment.querySelectorAll("pre > code")].filter(isDiagram))
    code.parentElement?.replaceWith(await draw(code.textContent ?? "", words));
  return fragment;
}

/** The server has looked at what it is. A file that only begins like a picture cannot be drawn, and then the words say so. */
async function picture(address: string, name: string, words: FrameWords): Promise<Node> {
  const one = new Image();
  one.alt = name;
  one.src = address;
  try {
    await one.decode();
  } catch {
    // intentionally ignored: the reason of the browser says nothing that a person could use
    return noteOf(words.noPicture);
  }
  return one;
}

/** Whether a person sees anything of it. A page that its scripts would have built has nothing without them. */
const isEmpty = (place: HTMLElement): boolean =>
  // biome-ignore lint/performance/useDomNodeTextContent: what a style hides, and the style itself, is nothing that a person sees
  place.innerText.trim() === "" && place.querySelector("svg, img, canvas, hr, input") === null;

async function show(): Promise<void> {
  const place = document.getElementById("content");
  const given = document.getElementById("wish")?.textContent;
  if (place === null || !given) return;
  const wish = JSON.parse(given) as FrameWish;
  const words = WORDS[wish.language];
  const root = document.documentElement;
  root.lang = wish.language;
  root.dataset.theme = wish.theme;
  root.dataset.kind = wish.kind;
  const style = document.createElement("style");
  style.textContent = `${tokens}\n${own}`;
  document.head.append(style);
  try {
    place.replaceChildren(await shown(wish, words));
    if (isEmpty(place)) place.replaceChildren(noteOf(words.empty), textOf(wish.text));
  } catch (error) {
    console.warn("the preview cannot be drawn", error);
    place.replaceChildren(
      noteOf(wish.kind === "picture" ? words.noPicture : words.failed),
      ...(wish.kind === "picture" ? [] : [textOf(wish.text)]),
    );
  }
  root.dataset.isShown = "true";
}

void show();
