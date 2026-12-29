/** What a person reads about the network that a command does not have: before the answer, and when it has failed for it. */
import { NO_NETWORK, type NoNetwork, networkAsked } from "@harness/tools";
import type { Language } from "../history/language.ts";

interface NetworkWords extends Readonly<Record<NoNetwork, string>> {
  readonly name: string;
  readonly failed: string;
}

const EN: NetworkWords = {
  name: "network",
  none: "none, also after a yes. Type the command in your own terminal",
  no_server:
    "none, also after a yes: a server on the internet cannot be reached. For one, type the command in your own terminal",
  failed: NO_NETWORK,
};
const EL: NetworkWords = {
  name: "δίκτυο",
  none: "κανένα, ούτε μετά από ναι. Γράψε την εντολή στο δικό σου τερματικό",
  no_server:
    "κανένα, ούτε μετά από ναι: η εντολή δεν φτάνει σε διακομιστή στο διαδίκτυο. Για έναν τέτοιο γράψε την στο δικό σου τερματικό",
  failed:
    "εδώ μια εντολή δεν έχει δίκτυο, ούτε μετά από ναι. Γράψε την στο δικό σου τερματικό",
};

/** The row of a question, and none when its command does not live from the network. */
export function networkRow(
  about: Parameters<typeof networkAsked>[0],
  language: Language = "en",
): (readonly [name: string, text: string])[] {
  const asked = networkAsked(about);
  const words = language === "el" ? EL : EN;
  return asked === null ? [] : [[words.name, words[asked]]];
}

/** Why a call failed, in the language of the person as far as the words are known here. The record has them in English. */
export const whyIn = (why: string, language: Language = "en"): string =>
  why === NO_NETWORK && language === "el" ? EL.failed : why;
