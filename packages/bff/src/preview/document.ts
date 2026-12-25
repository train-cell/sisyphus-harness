/**
 * The document of a preview (plan H13 "Trust in previews"). What it shows was written by a model, a tool or a file, so it may want
 * anything. It gets an address of its own whose answer puts it into a sandbox: the browser gives it an origin that belongs to nobody, so it
 * has no cookies, no storage and no way to the page around it. The policy lets it load nothing from anywhere, and lets only the programs of
 * the frame run. The text stands in it as data, and the program of the frame (`apps/web/src/preview/frame`) decides what is shown of it.
 */
import { randomBytes } from "node:crypto";
import type { FrameProgram } from "../page.ts";
import type { FrameWish } from "../wire.ts";

export interface PreviewDocument {
  readonly body: string;
  /** What the browser has to hold it to. */
  readonly rules: Readonly<Record<string, string>>;
}

/**
 * No policy of a page knows the way that calls between browsers take, so a program in the frame could still send a few bytes through it. The
 * document says that it speaks to nobody at all. A browser that does not know this word yet has no such calls in the document instead.
 */
const SPEAKS_TO = "()";
const NO_CALLS =
  'for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) delete globalThis[name];';

/**
 * A text can keep the browser busy for ever, with columns in columns for example. The browser then gives each preview a process of its own, so
 * neither the page around it nor another preview has to wait. A browser that does not know this word stops the window with the text.
 */
const OWN_PROCESS = "isolate-and-require-corp";

const HAS_DIAGRAM = /(?:`{3,}|~{3,}) *mermaid\b/;

export function documentOf(
  wish: FrameWish,
  program: (name: FrameProgram) => string,
): PreviewDocument {
  // A script runs only with this word. It belongs to one answer, and the text was there before it.
  const word = randomBytes(18).toString("base64");
  const run = (name: FrameProgram) => `<script nonce="${word}">${program(name)}</script>`;
  const needsDiagrams =
    wish.kind === "mermaid" || (wish.kind === "markdown" && HAS_DIAGRAM.test(wish.text));
  return {
    body: [
      '<!doctype html><html><head><meta charset="utf-8"><title>Preview</title>',
      `<script nonce="${word}">${NO_CALLS}</script></head>`,
      '<body><div id="content"></div>',
      // Inside of a script nothing ends the data but a stroke after this sign, and it has none of them.
      `<script type="application/json" id="wish">${JSON.stringify(wish).replaceAll("<", "\\u003c")}</script>`,
      ...(needsDiagrams ? [run("mermaid")] : []),
      run("frame"),
      "</body></html>",
    ].join("\n"),
    rules: {
      "Content-Security-Policy": [
        "sandbox allow-scripts",
        "default-src 'none'",
        `script-src 'nonce-${word}'`,
        "style-src 'unsafe-inline'",
        "img-src data:",
        "font-src data:",
        "media-src data:",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'",
      ].join("; "),
      "Connection-Allowlist": SPEAKS_TO,
      "Document-Isolation-Policy": OWN_PROCESS,
    },
  };
}
