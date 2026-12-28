/**
 * The words of a page as a person would see them, out of its HTML, and where its links go. Nothing of a page runs here. What a page hides from
 * the eye stays out: words that only a machine reads are the usual place for an order to it.
 */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { type Fetched, ReaderError } from "./reader.ts";
import type { Link, PageText } from "./run.ts";

const MOST_LINKS = 500;
const MOST_LINK_WORDS = 200;
const MOST_ADDRESS = 2_000;
/** Deeper than this a page is made to hurt its reader. */
const DEEPEST = 2_000;
/**
 * More than anybody writes. The standard opens again in each paragraph what a page has never closed, so a small page can make elements until there
 * is no memory left, and the whole program would end with it.
 */
const MOST_ELEMENTS = 500_000;

/** Nobody reads what stands in these. */
const SILENT = new Set(
  "head script style template iframe object embed canvas svg math audio video datalist".split(" "),
);
/** Each of them begins a line, and what comes after it begins another one. */
const BLOCKS = new Set(
  "address article aside blockquote body caption dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody tfoot thead tr ul".split(
    " ",
  ),
);

const TEXT =
  /^(?:text\/.*|application\/(?:.*\+)?(?:json|xml)|application\/(?:x-)?(?:javascript|yaml|toml|ndjson))$/;
const HTML = new Set(["text/html", "application/xhtml+xml"]);

/** The page as text. An answer that is no text is refused with its kind. */
export function wordsOf(page: Fetched): PageText {
  const { url, mime, isCut } = page;
  const isNamed = mime !== "" && mime !== "application/octet-stream";
  if (isNamed && !HTML.has(mime) && !TEXT.test(mime))
    throw new ReaderError("kind", `it is no text (${kindOf(mime)})`);
  if (!isNamed && page.body.includes(0)) throw new ReaderError("kind", "it is no text");
  const text = lettersOf(page);
  const isHtml = isNamed ? HTML.has(mime) : /^\s*(?:<!doctype html|<html)\b/i.test(text);
  if (!isHtml) return { url, title: "", text: text.trim(), links: [], isCut };
  return { ...fromHtml(text, url), isCut };
}

/** The kind as the server names it when it is a short name. Whatever else stands there is the word of a stranger, and it would stand here as ours. */
const kindOf = (mime: string): string =>
  /^(?:application|audio|font|image|model|video)\/[a-z0-9.+-]{1,15}$/.test(mime)
    ? mime
    : "another kind";

/** In this order: the mark at the beginning, the word of the server, the word of the page. Without one it is UTF-8 when it can be read so. */
function lettersOf({ body, charset }: Fetched): string {
  const start = body.subarray(0, 1_024).toString("latin1");
  const named = charset ?? /<meta[^>]{0,200}?charset\s*=\s*["']?([\w.:-]{1,40})/i.exec(start)?.[1];
  const hasMark = body.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
  if (hasMark || named === undefined) {
    try {
      // What was cut can end in the middle of a letter.
      return new TextDecoder("utf-8", { fatal: !hasMark }).decode(body, { stream: true });
    } catch {
      // intentionally ignored: it is no UTF-8, so it is read as the browsers read a page that says nothing
      return new TextDecoder("windows-1252").decode(body);
    }
  }
  try {
    return new TextDecoder(named).decode(body);
  } catch {
    // intentionally ignored: nobody knows this name, and a letter that is wrong is seen
    return new TextDecoder("utf-8").decode(body);
  }
}

type Step =
  | { readonly node: Tree.ChildNode; readonly depth: number; readonly isPre: boolean }
  | { readonly leaves: string; readonly link?: { readonly url: string; readonly from: number } };

function fromHtml(html: string, address: string): Omit<PageText, "isCut"> {
  const document = treeOf(html);
  const { title, base, main } = headOf(document, address);
  const links: Link[] = [];
  // What the page itself calls its main part comes first, and then the rest: nothing is lost, and nobody reads three menus before it.
  const first = main === null ? "" : textIn([main], base, links, null);
  const rest = textIn(document.childNodes, base, links, main);
  const text = [first, rest].filter((part) => part !== "").join("\n\n");
  return { url: address, title, text, links };
}

function treeOf(html: string): Tree.Document {
  let left = MOST_ELEMENTS;
  const createElement: typeof defaultTreeAdapter.createElement = (...of) => {
    left -= 1;
    if (left < 0) throw new ReaderError("kind", "it has more elements than any page has");
    return defaultTreeAdapter.createElement(...of);
  };
  return parse(html, {
    ...{ scriptingEnabled: false, treeAdapter: { ...defaultTreeAdapter, createElement } },
  });
}

function headOf(document: Tree.Document, address: string) {
  let title = "";
  let base = address;
  let main: Tree.Element | null = null;
  let mains = 0;
  const left: { node: Tree.ChildNode; depth: number }[] = [...document.childNodes]
    .reverse()
    .map((node) => ({ node, depth: 0 }));
  for (let one = left.pop(); one !== undefined; one = left.pop()) {
    const { node, depth } = one;
    if (!("tagName" in node) || depth > DEEPEST) continue;
    // What nobody sees has no main part and no title. Only the head is no part of the page and speaks of it all the same.
    if (node.tagName !== "head" && isUnseen(node)) continue;
    if (node.tagName === "title" && title === "") {
      title = plain(node.childNodes.map((child) => ("value" in child ? child.value : "")).join(""));
      continue;
    }
    const href = node.tagName === "base" ? said(node, "href") : null;
    if (href !== null && base === address && URL.canParse(href, address))
      base = new URL(href, address).href;
    if (node.tagName === "main" || said(node, "role") === "main") {
      mains += 1;
      main ??= node;
      continue;
    }
    for (const child of [...node.childNodes].reverse())
      left.push({ node: child, depth: depth + 1 });
  }
  return { title: title.slice(0, 300), base, main: mains === 1 ? main : null };
}

/** Without a call of itself for what is inside: a page can be a hundred thousand elements deep. */
function textIn(
  nodes: readonly Tree.ChildNode[],
  base: string,
  links: Link[],
  but: Tree.Element | null,
): string {
  const out = new Lines();
  const known = new Set(links.map(({ url }) => url));
  const left: Step[] = [...nodes].reverse().map((node) => ({ node, depth: 0, isPre: false }));
  for (let step = left.pop(); step !== undefined; step = left.pop()) {
    if ("leaves" in step) {
      if (step.link !== undefined) {
        const { url, from } = step.link;
        if (!known.has(url) && links.length < MOST_LINKS) {
          // More than are kept, because blanks go away.
          const words = plain(out.beginningAt(from, 10 * MOST_LINK_WORDS));
          links.push({ text: words.slice(0, MOST_LINK_WORDS), url });
        }
        known.add(url);
      }
      if (BLOCKS.has(step.leaves)) out.line();
      continue;
    }
    const { node, depth, isPre } = step;
    if (node.nodeName === "#text") {
      out.say((node as Tree.TextNode).value, isPre);
      continue;
    }
    if (!("tagName" in node) || node === but || depth > DEEPEST) continue;
    const { tagName } = node;
    if (isUnseen(node)) continue;
    if (tagName === "br") out.newLine();
    if (tagName === "img") {
      const picture = plain(said(node, "alt") ?? "");
      if (picture !== "") out.say(`[${picture}]`, false);
    }
    if (BLOCKS.has(tagName)) out.line(tagName === "p" || /^h[1-6]$/.test(tagName));
    if (/^h[1-6]$/.test(tagName)) out.say(`${"#".repeat(Number(tagName[1]))} `, false);
    if (tagName === "li") out.say("- ", false);
    if ((tagName === "td" || tagName === "th") && !out.isAtStart) out.say(" | ", false);
    const href = tagName === "a" ? said(node, "href") : null;
    const url = href === null ? null : addressIn(href, base);
    const link = url === null ? {} : { link: { url, from: out.place } };
    left.push({ leaves: tagName, ...link });
    const inside = { depth: depth + 1, isPre: isPre || tagName === "pre" };
    for (const child of [...node.childNodes].reverse()) left.push({ node: child, ...inside });
  }
  return out.text;
}

function addressIn(href: string, base: string): string | null {
  if (!URL.canParse(href, base)) return null;
  const url = new URL(href, base);
  url.hash = "";
  const isPage = url.protocol === "http:" || url.protocol === "https:";
  return isPage && url.href.length <= MOST_ADDRESS && url.href !== base ? url.href : null;
}

const said = (node: Tree.Element, name: string): string | null =>
  node.attrs.find((one) => one.name === name)?.value ?? null;

const UNSEEN =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*(?:0+(?:\.0*)?|\.0+)%?|font-size\s*:\s*(?:0+(?:\.0*)?|\.0+)[a-z%]*)\s*(?:!\s*important\s*)?(?:;|$)/i;
const REMARKS = /\/\*[\s\S]*?(?:\*\/|$)/g;

/**
 * What the page says plainly of itself. A style that stands elsewhere, a place outside of the window and the colour of the ground are not looked
 * at, so a page can still hide words from a person and not from us.
 */
const isUnseen = (node: Tree.Element): boolean =>
  SILENT.has(node.tagName) ||
  said(node, "hidden") !== null ||
  said(node, "aria-hidden")?.toLowerCase() === "true" ||
  UNSEEN.test((said(node, "style") ?? "").replace(REMARKS, " "));

const plain = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Text in lines, with no more than one empty line and one blank in a row. It is put together once, at the end: a page has many pieces. */
class Lines {
  readonly #pieces: string[] = [];
  /** The last two signs. Everything that is asked about the text is asked about its end. */
  #end = "";

  /** Where the text is now, for `beginningAt`. */
  get place(): number {
    return this.#pieces.length;
  }

  get isAtStart(): boolean {
    return this.#end === "" || this.#end.endsWith("\n");
  }

  get text(): string {
    // Line by line: one expression for the end of all lines would look at a long row of blanks again and again.
    return this.#pieces
      .join("")
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n")
      .trim();
  }

  /** The first letters after that place. A link can have the whole page in it, and hundreds of them the same one. */
  beginningAt(place: number, most: number): string {
    let letters = "";
    for (let at = place; at < this.#pieces.length && letters.length < most; at += 1)
      letters += this.#pieces[at]?.slice(0, most - letters.length);
    return letters;
  }

  say(text: string, isPre: boolean): void {
    if (isPre) {
      this.#add(text);
      return;
    }
    const words = text.replace(/\s+/g, " ");
    this.#add(this.isAtStart || this.#end.endsWith(" ") ? words.trimStart() : words);
  }

  /** The next word begins a line. */
  line(hasRoom = false): void {
    if (this.#end === "") return;
    if (!this.#end.endsWith("\n")) this.#add("\n");
    if (hasRoom && this.#end !== "\n\n") this.#add("\n");
  }

  newLine(): void {
    if (this.#end !== "" && this.#end !== "\n\n") this.#add("\n");
  }

  #add(piece: string): void {
    if (piece === "") return;
    this.#pieces.push(piece);
    this.#end = (this.#end + piece).slice(-2);
  }
}
