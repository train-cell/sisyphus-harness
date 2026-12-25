/** The few sentences that the gateway itself says in a chat, in the language of the message that it answers. */
import type { InboundMessage } from "./types.ts";

export type Sentence =
  | { readonly kind: "which_project"; readonly names: readonly string[] }
  | { readonly kind: "no_project" }
  | { readonly kind: "cannot_hear" }
  | { readonly kind: "failed" };

const MOST_NAMES = 12;

const listed = (names: readonly string[], more: string): string => {
  const shown = names.slice(0, MOST_NAMES).map((name) => `#${name}`);
  return shown.join(", ") + (names.length > MOST_NAMES ? more : "");
};

const GREEK = {
  which_project: (names: readonly string[]): string =>
    names.length === 0
      ? "Δεν ξέρω σε ποιο έργο να δουλέψω. Στείλε το ξανά και γράψε μπροστά το όνομα του έργου, για παράδειγμα #όνομα."
      : `Δεν ξέρω σε ποιο έργο να δουλέψω. Στείλε το ξανά και γράψε μπροστά ένα από αυτά: ${listed(names, " και άλλα")}.`,
  no_project: "Δεν υπάρχει ακόμη κανένα έργο εδώ. Άνοιξε πρώτα ένα στον υπολογιστή.",
  cannot_hear: "Δεν μπορώ ακόμη να ακούσω φωνητικά μηνύματα. Γράψε μου το σε κείμενο.",
  failed:
    "Δεν τα κατάφερα με αυτό το μήνυμα. Το προσπάθησα τρεις φορές. Δες τι έγινε στον υπολογιστή, ή στείλε το ξανά.",
};
const ENGLISH = {
  which_project: (names: readonly string[]): string =>
    names.length === 0
      ? "I do not know which project this is for. Send it again with the name of the project in front, for example #name."
      : `I do not know which project this is for. Send it again with one of these in front: ${listed(names, " and more")}.`,
  no_project: "There is no project here yet. Open one on the computer first.",
  cannot_hear: "I cannot listen to voice messages yet. Please write it as text.",
  failed:
    "I could not do this. I tried three times. Look on the computer what happened, or send it again.",
};

const inLanguage = (words: typeof GREEK, sentence: Sentence): string =>
  sentence.kind === "which_project" ? words.which_project(sentence.names) : words[sentence.kind];

/** A message without words says no language, so it is answered in both. */
export function say(sentence: Sentence, message: InboundMessage): string {
  const text = message.text ?? "";
  if (/\p{Script=Greek}/u.test(text)) return inLanguage(GREEK, sentence);
  if (/\p{L}/u.test(text)) return inLanguage(ENGLISH, sentence);
  return `${inLanguage(GREEK, sentence)}\n${inLanguage(ENGLISH, sentence)}`;
}
