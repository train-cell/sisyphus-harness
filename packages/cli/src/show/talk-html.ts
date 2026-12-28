/**
 * A conversation as one web page for a person (extras §2): one file, with no script, nothing from outside, its style inline, a light and a
 * dark look, and headings and lists that a screen reader reads in order. It says what the Markdown says, from the same record: every word
 * has been through the kernel and the same check as the Markdown, and every word goes through `escapeHtml` here.
 */
import type { Language } from "../history/language.ts";
import { type Look, localTime } from "./look.ts";
import { receiptText } from "./receipt.ts";
import { type Talk, type Task, WORDS } from "./talk.ts";

/** Nothing loads from anywhere: no script, no picture, no style sheet from outside, and no form or base address. */
export const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/** The colours are the system's own, so the page is light or dark with the computer. */
const STYLE = `:root { color-scheme: light dark; }
body { margin: 0 auto; max-width: 44rem; padding: 1.25rem; font: 1rem/1.6 system-ui, sans-serif; background: Canvas; color: CanvasText; }
h1 { font-size: 1.4rem; overflow-wrap: anywhere; }
h2 { font-size: 1.05rem; border-top: 1px solid GrayText; padding-top: 1rem; }
h3 { font-size: 1rem; }
.said, .answer { white-space: pre-wrap; overflow-wrap: anywhere; }
.calls { font-family: ui-monospace, monospace; font-size: 0.9rem; }
.failed { font-weight: bold; }
.receipt { font-size: 0.9rem; white-space: pre-wrap; }`;

const ENTITIES = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

/** Every word that comes from the record goes through here, so no text can open a tag or an attribute. */
export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/gu, (mark) => ENTITIES.get(mark) ?? mark);

export function talkHtml(talk: Talk, language: Language, look: Look): string {
  const words = WORDS[language];
  const title = `${words.title} ${talk.session_id}`;
  const project = talk.project_id === null ? [] : [`${words.project}: ${talk.project_id}`];
  const began = [...project, `${words.began}: ${localTime(talk.began_at)}`].join(" · ");
  const tasks = talk.tasks.map((task, number) => taskHtml(task, number, words, look));
  return [
    "<!doctype html>",
    `<html lang="${language}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${POLICY}">`,
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${STYLE}</style>`,
    "</head>",
    "<body>",
    "<main>",
    `<h1>${escapeHtml(title)}</h1>`,
    `<p>${escapeHtml(began)}</p>`,
    ...tasks,
    "</main>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function taskHtml(task: Task, number: number, words: (typeof WORDS)[Language], look: Look): string {
  const id = `task-${number + 1}`;
  const parts = [
    `<section aria-labelledby="${id}">`,
    `<h2 id="${id}">${escapeHtml(words.you)} · <time datetime="${escapeHtml(task.at)}">${escapeHtml(localTime(task.at))}</time></h2>`,
  ];
  if (task.said !== "") parts.push(`<p class="said">${escapeHtml(task.said)}</p>`);
  let calls: string[] = [];
  const flush = () => {
    if (calls.length > 0) parts.push(`<ul class="calls">${calls.join("")}</ul>`);
    calls = [];
  };
  let isAnswering = false;
  for (const step of task.steps) {
    if (step.kind === "call") {
      const failed = step.failed === true ? '<span class="failed">✗</span> ' : "";
      calls.push(
        `<li>${failed}<code>${escapeHtml(step.tool ?? "")}</code> ${escapeHtml(step.text)}</li>`,
      );
      isAnswering = false;
      continue;
    }
    flush();
    if (step.kind === "said") {
      parts.push(
        `<p class="said"><strong>${escapeHtml(words.you)}:</strong> ${escapeHtml(step.text)}</p>`,
      );
    } else {
      if (!isAnswering) parts.push(`<h3>${escapeHtml(words.answer)}</h3>`);
      parts.push(`<p class="answer">${escapeHtml(step.text)}</p>`);
    }
    isAnswering = step.kind === "answer";
  }
  flush();
  // Without a receipt the page still says where the task stands, or that nobody knows it.
  const end =
    task.receipt != null
      ? receiptText(task.receipt, look)
      : `${words.state}: ${task.state ?? words.unknown}`;
  parts.push(`<p class="receipt">${escapeHtml(end)}</p>`);
  parts.push("</section>");
  return parts.join("\n");
}
