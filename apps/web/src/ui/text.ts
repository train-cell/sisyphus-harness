/**
 * Text of models, tools and files on its way to the screen (plan H13 "Trust in previews"). It is always shown as text. What a terminal
 * would obey and what nobody would see is taken out, and only an address that is safe to follow becomes a link.
 */
import { oneLine as inOneLine, visible, written, writtenInText } from "@harness/tools/text";

/** Orders to a terminal: colors, the place of the cursor, the title of the window, links with another address below them. */
const ORDERS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these signs are what is taken out
  /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\u001b\u009b][[()#;?]*(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]/g;

export const plain = (text: string): string =>
  visible(text.replace(/\r\n?/g, "\n").replace(ORDERS, ""));

export const oneLine = (text: string, most: number): string => inOneLine(plain(text), most);

const named = (sign: string): string =>
  `⟨U+${(sign.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;
const inLines = (sign: string): string => (sign === "\n" || sign === "\t" ? sign : named(sign));

/** Every sign that nobody sees, by its number. In a command that somebody is asked about nothing may be left out: it would run with them. */
export const exposed = (text: string): string => written(text, inLines);

/** For a line of a file. Pictures and some languages need such signs, and there they stay as they are. */
export const exposedInText = (text: string): string => writtenInText(text, inLines);

/** For a name of a file or a folder. A line break or a tabulator in it would look like a space, and so like the name of another file. */
export const exposedName = (name: string): string => written(name, named);

/**
 * The language of a text that somebody else has written, for a screen reader: with the voice of another language nobody understands it. Nobody
 * says which one it is, so the letters do. The program itself speaks these two.
 */
export const spokenIn = (text: string): "el" | "en" =>
  /\p{Script=Greek}/u.test(text) ? "el" : "en";

/** A word of a line for the terminal. A name with a space in it would else be two. */
export const quoted = (word: string): string =>
  /^[\p{L}\p{N}_./:-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

interface Link {
  /** The words as they stand in the text. */
  readonly text: string;
  readonly href: string;
  /** Where it really goes, when the words look different. */
  readonly host: string | null;
}

const ADDRESS = /https?:\/\/[^\s<>"'`\\]+/giu;
/** Signs that belong to the sentence and not to the address. */
const AFTER = /[.,;:!?·…)\]}»”’*_]+$/u;
const LONGEST_ADDRESS = 2_048;

export function partsOf(text: string): readonly (string | Link)[] {
  const parts: (string | Link)[] = [];
  let end = 0;
  for (const { 0: found, index } of text.matchAll(ADDRESS)) {
    const words = found.replace(AFTER, "");
    const link = linkOf(words);
    if (link === null) continue;
    if (index > end) parts.push(text.slice(end, index));
    parts.push(link);
    end = index + words.length;
  }
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

function linkOf(words: string): Link | null {
  if (words.length > LONGEST_ADDRESS || !URL.canParse(words)) return null;
  const url = new URL(words);
  // With a name and a password in front of it, an address looks like another one than it is.
  if (!/^https?:$/.test(url.protocol) || url.username !== "" || url.password !== "") return null;
  if (!isPublic(url.hostname)) return null;
  const typed = /^https?:\/\/([^/?#:]+)/i.exec(words)?.[1]?.toLowerCase();
  return { text: words, href: url.href, host: typed === url.hostname ? null : url.hostname };
}

/** Text of a model must not lead a person to a service of this computer or of the home network with one click. */
function isPublic(host: string): boolean {
  if (host.startsWith("[")) return false;
  const numbers = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (numbers !== null) {
    const [first, second] = [Number(numbers[1]), Number(numbers[2])];
    const isOwn =
      first === 0 ||
      first === 10 ||
      first === 127 ||
      first >= 224 ||
      (first === 100 && second >= 64 && second < 128) ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second < 32) ||
      (first === 192 && second === 168);
    return !isOwn;
  }
  const name = host.replace(/\.$/, "");
  return (
    name.includes(".") && !/\.(?:localhost|local|internal|lan|home|arpa|invalid|test)$/.test(name)
  );
}

/** The first lines of a long text, and how many are left. */
export function firstLines(text: string, most: number): { shown: string; left: number } {
  let end = -1;
  for (let line = 0; line < most; line += 1) {
    end = text.indexOf("\n", end + 1);
    if (end < 0) return { shown: text, left: 0 };
  }
  const left = text.slice(end + 1).split("\n").length;
  return { shown: text.slice(0, end), left };
}
