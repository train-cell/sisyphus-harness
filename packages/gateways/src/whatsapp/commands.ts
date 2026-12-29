/**
 * What an owner's message asks for, when it is a command of H15 (`diff`, `approve`, `reject`, `rollback`, and the commands with a slash).
 * Any other text is free text, a task, and goes to the router of the core. Only the owner's own chat can give a sensitive command: that
 * rule is checked by the caller, with the chat kind of the message.
 */

export type Command =
  | { readonly kind: "diff"; readonly id: string }
  | { readonly kind: "approve"; readonly id: string; readonly code: string }
  | { readonly kind: "reject"; readonly id: string; readonly reason: string }
  /** The change to take back, as the owner names it: a card (`SIS-42`), a change by its ID or its beginning, or a part. */
  | { readonly kind: "rollback"; readonly change: string }
  | { readonly kind: "recall"; readonly query: string }
  | { readonly kind: "remember"; readonly text: string }
  | { readonly kind: "voice"; readonly mode: "auto" | "text" | "audio" }
  | { readonly kind: "status" }
  | { readonly kind: "models" }
  | { readonly kind: "away"; readonly on: boolean }
  | { readonly kind: "screenshot" }
  | { readonly kind: "subscribe"; readonly destination: string; readonly days: string }
  | { readonly kind: "unsubscribe" }
  | { readonly kind: "help" }
  | { readonly kind: "unknown_slash" };

/** The card number the owner sees: `SIS-42`. */
const CARD = /^SIS-(\d{1,9})$/i;
/** A card, a change or a part of the harness: the name of each is one word of these signs. */
const NAME = /^[A-Za-z0-9._-]{1,120}$/;

/** The number of the card, without its prefix, or undefined when the word is no card. */
export function cardNumber(word: string): string | undefined {
  return CARD.exec(word)?.[1];
}

/**
 * The Greek words of the commands that answer a card, folded: people type them without the accent. The English words are the same commands. Two of
 * the verbs have two forms that people write as an order.
 */
const VERBS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    ενέκρινε: "approve",
    έγκρινε: "approve",
    απέρριψε: "reject",
    απόρριψε: "reject",
    δες: "diff",
    αναίρεσε: "rollback",
  }).map(([word, verb]) => [foldWord(word), verb]),
);

/**
 * The slash commands with a Greek name beside the English one (seventh brief point 7). One table for both languages: `/help` and
 * `/βοήθεια` show it (`helpText` in answer.ts), and the guide lists the same rows (packages/gateways/test/whatsapp/command-names.test.ts).
 * `english` and `greek` are the words as they are written; the bar in `/away on|off` is a choice, not a word the owner types.
 */
export const COMMAND_NAMES = [
  { command: "help", english: "/help", greek: "/βοήθεια" },
  { command: "status", english: "/status", greek: "/κατάσταση" },
  { command: "models", english: "/models", greek: "/μοντέλα" },
  { command: "away", english: "/away on|off", greek: "/λείπω ναι|όχι" },
  { command: "screenshot", english: "/screenshot", greek: "/οθόνη" },
  {
    command: "subscribe",
    english: "/subscribe <number> <days>",
    greek: "/εγγραφή <αριθμός> <μέρες>",
  },
  { command: "unsubscribe", english: "/unsubscribe", greek: "/ακύρωση" },
  { command: "briefing", english: "/briefing HH:MM|off", greek: "/ενημέρωση ΩΩ:ΛΛ|όχι" },
  { command: "recall", english: "/recall <words>", greek: "/βρες <λέξεις>" },
  { command: "remember", english: "/remember <text>", greek: "/κράτησε <κείμενο>" },
  { command: "voice", english: "/voice auto|text|audio", greek: "/φωνή auto|text|audio" },
] as const;
type CommandRow = (typeof COMMAND_NAMES)[number];

/**
 * A word as the owner may type it: no accents, no capitals, and a final sigma read as a sigma. The Greek and the English names are compared
 * through it, so `/Κατάσταση`, `/κατασταση` and `/ΚΑΤΑΣΤΑΣΗ` are the same command.
 */
export function foldWord(word: string): string {
  return word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/ς/g, "σ");
}

/** The row of a command by the first word of its slash form, English or Greek, folded. */
const SLASH_BY_WORD = new Map<string, CommandRow>();
for (const row of COMMAND_NAMES) {
  SLASH_BY_WORD.set(foldWord(row.english.split(" ")[0] ?? ""), row);
  SLASH_BY_WORD.set(foldWord(row.greek.split(" ")[0] ?? ""), row);
}

/** The row of the command whose name stands in front of a text, whatever comes behind it. */
export const slashRowOf = (text: string): CommandRow | undefined =>
  SLASH_BY_WORD.get(foldWord(text.trim().split(/\s+/u)[0] ?? ""));

/** A project in front of a question to its memory: `#shop /recall the opening hours`. */
const TAG_BEFORE = /^(#\S+)\s+(\/[\s\S]*)$/u;

/** The name of the project that stands before `/recall` or `/remember`, and the command behind it. Every other command is about no project. */
export function memoryCommandOf(
  text: string,
): { readonly tag: string; readonly command: Command } | undefined {
  const [, tag, rest] = TAG_BEFORE.exec(text.normalize("NFC").trim()) ?? [];
  const command = rest === undefined ? undefined : commandOf(rest);
  return tag !== undefined && (command?.kind === "recall" || command?.kind === "remember")
    ? { tag, command }
    : undefined;
}

/** The command of a text, or undefined when the text is free text. */
export function commandOf(text: string): Command | undefined {
  const value = text.normalize("NFC").trim();
  if (value === "") return undefined;
  const [first = "", ...rest] = value.split(/\s+/);
  const word = first.toLowerCase();
  if (word.startsWith("/")) return slashCommand(first, rest, value);
  const verb = VERBS.get(foldWord(first)) ?? word;
  if (verb === "diff" && rest.length === 1 && cardNumber(rest[0] ?? "") !== undefined)
    return { kind: "diff", id: rest[0] ?? "" };
  // An approve or a reject that names a card is always a command, even a wrong one: it is refused, and never runs as a task.
  // Any other message is free text. Free text cannot approve anything: only the kernel decides.
  const names = cardNumber(rest[0] ?? "") !== undefined;
  // Everything behind the number is the code. A yes with a condition behind its code then fits no question, instead of being a yes without it.
  if (verb === "approve" && names)
    return { kind: "approve", id: rest[0] ?? "", code: rest.slice(1).join(" ").toUpperCase() };
  if (verb === "reject" && names)
    return { kind: "reject", id: rest[0] ?? "", reason: rest.slice(1).join(" ") };
  if (verb === "rollback" && rest.length === 1 && NAME.test(rest[0] ?? ""))
    return { kind: "rollback", change: rest[0] ?? "" };
  return undefined;
}

function slashCommand(first: string, rest: readonly string[], value: string): Command {
  const name = slashRowOf(first)?.command;
  if (name === undefined) return { kind: "unknown_slash" };
  // The argument is cut by the length of the word as typed: folding can change the length of a Greek word.
  const argument = value.slice(first.length).trim();
  switch (name) {
    case "help":
      return rest.length === 0 ? { kind: "help" } : { kind: "unknown_slash" };
    case "status":
      return rest.length === 0 ? { kind: "status" } : { kind: "unknown_slash" };
    case "models":
      return rest.length === 0 ? { kind: "models" } : { kind: "unknown_slash" };
    case "screenshot":
      return rest.length === 0 ? { kind: "screenshot" } : { kind: "unknown_slash" };
    case "recall":
      return argument === "" ? { kind: "unknown_slash" } : { kind: "recall", query: argument };
    case "remember":
      return argument === "" ? { kind: "unknown_slash" } : { kind: "remember", text: argument };
    case "away": {
      if (rest.length !== 1) return { kind: "unknown_slash" };
      const on = foldWord(rest[0] ?? "");
      if (on === "on" || on === "ναι") return { kind: "away", on: true };
      return on === "off" || on === "οχι" ? { kind: "away", on: false } : { kind: "unknown_slash" };
    }
    case "subscribe":
      return rest.length === 2
        ? { kind: "subscribe", destination: rest[0] ?? "", days: rest[1] ?? "" }
        : { kind: "unknown_slash" };
    case "unsubscribe":
      return rest.length === 0 ? { kind: "unsubscribe" } : { kind: "unknown_slash" };
    case "voice":
      if (rest.length !== 1) return { kind: "unknown_slash" };
      if (rest[0] === "auto" || rest[0] === "text" || rest[0] === "audio")
        return { kind: "voice", mode: rest[0] };
      return { kind: "unknown_slash" };
    default:
      return { kind: "unknown_slash" };
  }
}
