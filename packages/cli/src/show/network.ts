/** What a person reads about the network that a command does not have: before the answer, and when it has failed. */
import { FAILED_WITHOUT, type NoNetwork, networkAsked } from "@harness/tools";
import type { Language } from "../history/language.ts";

interface NetworkWords extends Readonly<Record<NoNetwork, string>> {
  readonly name: string;
  readonly failed: Readonly<Record<keyof typeof FAILED_WITHOUT, string>>;
}

const EN: NetworkWords = {
  name: "network",
  none: "none, also after a yes. In your own terminal nothing holds the command back, so read it first",
  no_server:
    "none, also after a yes: a server on the internet cannot be reached. In your own terminal nothing holds the command back, so read it first",
  code: "none, also after a yes",
  failed: FAILED_WITHOUT,
};
const EL: NetworkWords = {
  name: "δίκτυο",
  none: "κανένα, ούτε μετά από ναι. Στο δικό σου τερματικό τίποτα δεν κρατά την εντολή, γι' αυτό διάβασέ την πρώτα",
  no_server:
    "κανένα, ούτε μετά από ναι: η εντολή δεν φτάνει σε διακομιστή στο διαδίκτυο. Στο δικό σου τερματικό τίποτα δεν την κρατά, γι' αυτό διάβασέ την πρώτα",
  code: "κανένα, ούτε μετά από ναι",
  failed: {
    known:
      "εδώ μια εντολή δεν έχει δίκτυο, ούτε μετά από ναι. Στο δικό σου τερματικό τίποτα δεν την κρατά, γι' αυτό διάβασέ την πρώτα",
    code: "εδώ μια εντολή δεν έχει δίκτυο, ούτε μετά από ναι",
    other: "η έξοδος μιλά για δίκτυο που λείπει: εδώ μια εντολή δεν έχει, ούτε μετά από ναι",
  },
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

const KINDS = ["known", "code", "other"] as const;

/** What stands below a failed call, in the language of the person as far as the words are known here. The record has them in English. */
export function whyIn(why: string, language: Language = "en"): string {
  const kind = KINDS.find((one) => FAILED_WITHOUT[one] === why);
  return language === "el" && kind !== undefined ? EL.failed[kind] : why;
}
