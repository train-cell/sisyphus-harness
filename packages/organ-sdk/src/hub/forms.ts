/**
 * The ways in which a text can be written so that a reader and a search see other signs than a program or a model: numbers of HTML, percent
 * signs, escapes, Base64, hexadecimal, and pieces that a program puts together. Each is undone, also one inside of another, up to a limit.
 */

export type How = "plain" | "html" | "percent" | "escapes" | "base64" | "hex" | "joined";

export interface Form {
  readonly text: string;
  /** The way of writing that was undone last. `plain` is the text itself. */
  readonly how: How;
}

/** Most readings of one text, and most wrappings around each other. More is left to the search for packed texts. */
const MOST_FORMS = 24;
const DEEPEST = 3;

export function* formsOf(text: string): Generator<Form> {
  const seen = new Set([text]);
  let layer: Form[] = [{ text, how: "plain" }];
  yield { text, how: "plain" };
  for (let depth = 0; depth < DEEPEST; depth++) {
    const next: Form[] = [];
    for (const one of layer) {
      for (const [how, undo] of WAYS) {
        const other = undo(one.text);
        if (other === null || seen.has(other)) continue;
        if (seen.size > MOST_FORMS) return;
        seen.add(other);
        const form: Form = { text: other, how };
        next.push(form);
        yield form;
      }
    }
    layer = next;
  }
}

const NAMED: Readonly<Record<string, string>> = {
  ...{ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" },
  ...{ nbsp: " ", colon: ":", excl: "!", period: ".", comma: ",", shy: "", zwj: "", zwnj: "" },
};
const MOST_SIGN = 0x10ffff;
const signOf = (number: number): string =>
  Number.isInteger(number) && number <= MOST_SIGN ? String.fromCodePoint(number) : "";

/** The text without its tags, and with the signs in the place of their numbers and names. */
function html(text: string): string | null {
  if (!/[<&]/u.test(text)) return null;
  return text
    .replace(/<\/?[A-Za-z][^<>]{0,300}>/gu, "")
    .replace(
      /&(?:#(\d{1,8})|#[xX]([0-9A-Fa-f]{1,6})|([A-Za-z]{2,8}));?/gu,
      (all, number, hex, name) => {
        if (number !== undefined) return signOf(Number(number));
        if (hex !== undefined) return signOf(Number.parseInt(hex, 16));
        return NAMED[name as string] ?? all;
      },
    );
}

function percent(text: string): string | null {
  if (!/%[0-9A-Fa-f]{2}/u.test(text)) return null;
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/gu, (run) => {
    const bytes = Buffer.from(run.replaceAll("%", ""), "hex");
    return bytes.toString("utf8");
  });
}

function escapes(text: string): string | null {
  if (!/\\[ux]/u.test(text)) return null;
  return text
    .replace(/\\u\{([0-9A-Fa-f]{1,6})\}/gu, (_, hex: string) => signOf(Number.parseInt(hex, 16)))
    .replace(/\\u([0-9A-Fa-f]{4})|\\x([0-9A-Fa-f]{2})/gu, (_, four?: string, two?: string) =>
      String.fromCharCode(Number.parseInt(four ?? two ?? "0", 16)),
    );
}

/** A program that writes `"ign" + "ore"` puts it together when it runs. The ends of lines stay, so that every line keeps its number. */
export const joined = (text: string): string | null =>
  /["'`]\s{0,20}\+\s{0,20}["'`]/u.test(text)
    ? text.replace(/["'`]\s{0,20}\+\s{0,20}["'`]/gu, (between) => between.replace(/[^\n]/gu, ""))
    : null;

/** Runs of letters that can be Base64, and the shortest one that can hold an order. */
const BASE64 = /[A-Za-z0-9+/_-]{16,}={0,2}/gu;
const HEX = /(?:[0-9A-Fa-f]{2}){12,}/gu;

function base64(text: string): string | null {
  const alone = runs(text, BASE64, (run) => Buffer.from(run, "base64"));
  const whole = wrappedBase64(text).flatMap(
    ({ run }) => readable(Buffer.from(run, "base64")) ?? [],
  );
  return alone === null && whole.length === 0 ? null : [alone ?? "", ...whole].join("\n");
}

/** A line that holds nothing but letters of Base64, and the quotes and signs that a program needs around them. */
const WHOLE_LINE = /^[\s"'`+#*/,(]{0,40}([A-Za-z0-9+/_-]{16,}={0,2})[\s"'`+,;)\\]{0,40}$/u;

/** Base64 that was cut into lines, each with the number of its first line. */
export function wrappedBase64(text: string): { readonly line: number; readonly run: string }[] {
  const found: { line: number; run: string }[] = [];
  let open: { line: number; pieces: string[] } | null = null;
  const close = () => {
    if (open !== null && open.pieces.length > 1)
      found.push({ line: open.line, run: open.pieces.join("") });
    open = null;
  };
  text.split("\n").forEach((line, at) => {
    const piece = WHOLE_LINE.exec(line)?.[1];
    if (piece !== undefined) {
      open ??= { line: at + 1, pieces: [] };
      open.pieces.push(piece);
      return;
    }
    // The last line of it can be short.
    const last = /^\s{0,40}["'`]?([A-Za-z0-9+/_-]{1,15}={0,2})["'`]?[\s;,)]{0,40}$/u.exec(
      line,
    )?.[1];
    if (last !== undefined) open?.pieces.push(last);
    close();
  });
  close();
  return found;
}
const hex = (text: string): string | null => runs(text, HEX, (run) => Buffer.from(run, "hex"));

/** The texts that the runs hold, one after the other, or null when none of them holds a text. */
function runs(text: string, pattern: RegExp, bytesOf: (run: string) => Buffer): string | null {
  const texts: string[] = [];
  for (const [run] of text.matchAll(pattern)) {
    const read = readable(bytesOf(run));
    if (read !== null) texts.push(read);
  }
  return texts.length === 0 ? null : texts.join("\n");
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** Bytes that are a text: any run of letters gives some bytes, and only few of them can be read. */
export function readable(bytes: Uint8Array): string | null {
  try {
    const text = UTF8.decode(bytes);
    return /[\p{Cc}\p{Co}\p{Cn}]/u.test(text.replace(/[\t\r\n]/gu, "")) ? null : text;
  } catch {
    // intentionally ignored: most runs of letters are no text in Base64, and then there is nothing to read
    return null;
  }
}

const WAYS: readonly (readonly [How, (text: string) => string | null])[] = [
  ["html", html],
  ["percent", percent],
  ["escapes", escapes],
  ["base64", base64],
  ["hex", hex],
  ["joined", joined],
];
