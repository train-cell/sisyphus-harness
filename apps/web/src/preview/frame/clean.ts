/** Takes out of a text what could act, load or lead away, and says in its place what was there. */
import DOMPurify from "dompurify";
import type { FrameWords } from "./words.ts";

type Marked = "html" | "svg" | "markdown";

const SVG = { svg: true, svgFilters: true };
const HTML = { html: true, mathMl: true, ...SVG };

/** The result still belongs to a document that loads nothing, until it is put into the page of the frame. */
export function clean(text: string, kind: Marked, words: FrameWords): DocumentFragment {
  const fragment = DOMPurify.sanitize(text, {
    RETURN_DOM_FRAGMENT: true,
    FORCE_BODY: true,
    USE_PROFILES: kind === "svg" ? SVG : HTML,
    // A README has the look of this frame. A page and a drawing bring their own.
    FORBID_TAGS: kind === "markdown" ? ["style"] : [],
    FORBID_ATTR: ["srcset", "ping", "autofocus"],
  });
  if (fragment === null) throw new Error("the text could not be cleaned");
  for (const link of fragment.querySelectorAll("a, area")) withoutWay(link);
  for (const one of fragment.querySelectorAll(
    "img, image, feImage, use, audio, video, source, track",
  ))
    withoutLoad(one, words);
  for (const control of fragment.querySelectorAll("button, input, select, textarea"))
    control.setAttribute("disabled", "");
  // A task in a list has only a box, which says nothing to somebody who hears the page.
  for (const box of fragment.querySelectorAll(
    'li > input[type="checkbox"], li > p > input[type="checkbox"]',
  ))
    if (!box.hasAttribute("aria-label"))
      box.setAttribute("aria-label", box.hasAttribute("checked") ? words.done : words.notDone);
  return fragment;
}

const WAYS = ["href", "xlink:href"] as const;
const addressOf = (one: Element, names: readonly string[]): string =>
  names.map((name) => one.getAttribute(name) ?? "").find((address) => address !== "") ?? "";

/** A link opens nothing here. A person sees where it would have led, whatever its words say, and can copy it. */
function withoutWay(link: Element): void {
  const address = addressOf(link, WAYS);
  if (address === "" || address.startsWith("#")) return;
  for (const name of [...WAYS, "target"]) link.removeAttribute(name);
  if (!(link instanceof HTMLElement)) {
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = address;
    link.prepend(title);
    return;
  }
  link.classList.add("way");
  if (link.textContent?.trim() === address) return;
  const seen = document.createElement("span");
  seen.className = "address";
  seen.textContent = ` (${address})`;
  link.append(seen);
}

/** The rules of the document let nothing be loaded, so a picture from elsewhere would be a hole without a word. */
function withoutLoad(one: Element, words: FrameWords): void {
  const address = addressOf(one, ["src", ...WAYS]);
  if (address === "" || address.startsWith("data:") || address.startsWith("#")) return;
  if (!(one instanceof HTMLImageElement)) {
    one.remove();
    return;
  }
  const note = document.createElement("span");
  note.className = "missing";
  note.textContent = [words.picture, one.alt, address].filter((part) => part !== "").join(" · ");
  one.replaceWith(note);
}
