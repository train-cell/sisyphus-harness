/**
 * What an owner's message asks for, when it is a command of H15 (`diff`, `approve`, `reject`, `rollback`, and the commands with a slash).
 * Any other text is free text, a task, and goes to the router of the core. Only the owner's own chat can give a sensitive command: that
 * rule is checked by the caller, with the chat kind of the message.
 */

export type Command =
  | { readonly kind: "diff"; readonly id: string }
  | { readonly kind: "approve"; readonly id: string; readonly code: string }
  | { readonly kind: "reject"; readonly id: string; readonly reason: string }
  | { readonly kind: "rollback"; readonly artifact: string }
  | { readonly kind: "recall"; readonly query: string }
  | { readonly kind: "remember"; readonly text: string }
  | { readonly kind: "voice"; readonly mode: "auto" | "text" | "audio" }
  | { readonly kind: "status" }
  | { readonly kind: "models" }
  | { readonly kind: "away"; readonly on: boolean }
  | { readonly kind: "screenshot" }
  | { readonly kind: "subscribe"; readonly destination: string; readonly days: string }
  | { readonly kind: "unsubscribe" }
  | { readonly kind: "unknown_slash" };

/** The card number the owner sees: `SIS-42`. */
const CARD = /^SIS-(\d{1,9})$/i;
/** The short code of a card, as the kernel shows it: eight signs in two groups of four. */
const ARTIFACT = /^[A-Za-z0-9._-]{1,120}$/;

/** The number of the card, without its prefix, or undefined when the word is no card. */
export function cardNumber(word: string): string | undefined {
  return CARD.exec(word)?.[1];
}

/** The command of a text, or undefined when the text is free text. */
/** The Greek words of the commands that answer a card. The English words are the same commands. */
const VERBS: Readonly<Record<string, string>> = {
  ενέκρινε: "approve",
  απέρριψε: "reject",
  δες: "diff",
};

export function commandOf(text: string): Command | undefined {
  const value = text.normalize("NFC").trim();
  if (value === "") return undefined;
  const [first = "", ...rest] = value.split(/\s+/);
  const word = first.toLowerCase();
  if (word.startsWith("/")) return slashCommand(word, rest, value);
  const verb = VERBS[word] ?? word;
  if (verb === "diff" && rest.length === 1 && cardNumber(rest[0] ?? "") !== undefined)
    return { kind: "diff", id: rest[0] ?? "" };
  // An approve or a reject that names a card is always a command, even a wrong one: it is refused, and never runs as a task.
  // Any other message is free text. Free text cannot approve anything: only the kernel decides.
  const names = cardNumber(rest[0] ?? "") !== undefined;
  if (verb === "approve" && names)
    return { kind: "approve", id: rest[0] ?? "", code: (rest[1] ?? "").toUpperCase() };
  if (verb === "reject" && names)
    return { kind: "reject", id: rest[0] ?? "", reason: rest.slice(1).join(" ") };
  if (word === "rollback" && rest.length === 1 && ARTIFACT.test(rest[0] ?? ""))
    return { kind: "rollback", artifact: rest[0] ?? "" };
  return undefined;
}

function slashCommand(word: string, rest: readonly string[], value: string): Command {
  const argument = value.slice(word.length).trim();
  switch (word) {
    case "/status":
      return rest.length === 0 ? { kind: "status" } : { kind: "unknown_slash" };
    case "/models":
      return rest.length === 0 ? { kind: "models" } : { kind: "unknown_slash" };
    case "/screenshot":
      return rest.length === 0 ? { kind: "screenshot" } : { kind: "unknown_slash" };
    case "/recall":
      return argument === "" ? { kind: "unknown_slash" } : { kind: "recall", query: argument };
    case "/remember":
      return argument === "" ? { kind: "unknown_slash" } : { kind: "remember", text: argument };
    case "/away":
      if (rest.length !== 1) return { kind: "unknown_slash" };
      if (rest[0] === "on") return { kind: "away", on: true };
      return rest[0] === "off" ? { kind: "away", on: false } : { kind: "unknown_slash" };
    case "/subscribe":
      return rest.length === 2
        ? { kind: "subscribe", destination: rest[0] ?? "", days: rest[1] ?? "" }
        : { kind: "unknown_slash" };
    case "/unsubscribe":
      return rest.length === 0 ? { kind: "unsubscribe" } : { kind: "unknown_slash" };
    case "/voice":
      if (rest.length !== 1) return { kind: "unknown_slash" };
      if (rest[0] === "auto" || rest[0] === "text" || rest[0] === "audio")
        return { kind: "voice", mode: rest[0] };
      return { kind: "unknown_slash" };
    default:
      return { kind: "unknown_slash" };
  }
}
