/** What the API itself says to a person inside an answer, in the language of the request. */

export interface ForPerson {
  readonly goal: string;
  readonly command: string;
}

/** A name of a file or an address says nothing about the language: "Write νέο.txt" is an English wish. */
const NAMES = /\S*[./\\][\p{L}\p{N}]\S*/gu;
const isGreek = (text: string): boolean => /\p{Script=Greek}/u.test(text.replace(NAMES, " "));

export function questionWords(
  { goal, command }: ForPerson,
  { run_id, code, summary }: { run_id: string; code: string; summary: string },
): string {
  return isGreek(goal)
    ? `Η εργασία περιμένει το «ναι» σου: ${summary}\nΑπό εδώ δεν μπορεί να δοθεί. Απάντησε στον υπολογιστή σου: ${command} approve ${code} (ή ${command} deny ${code})\nΜετά συνεχίζει μόνη της: ${command} watch ${run_id}`
    : `This run waits for your yes: ${summary}\nIt cannot be given here. Answer on your own computer: ${command} approve ${code} (or ${command} deny ${code})\nAfter that the run goes on by itself: ${command} watch ${run_id}`;
}

export function notAllowedWords(
  { goal, command }: ForPerson,
  { run_id, summaries }: { run_id: string; summaries: readonly string[] },
): string {
  const list = [...new Set(summaries)].map((one) => `- ${one}`).join("\n");
  return isGreek(goal)
    ? `Αυτά χρειάζονταν το «ναι» σου και δεν έγιναν, γιατί από εδώ δεν μπορεί να ρωτηθεί κανείς:\n${list}\nΟλόκληρη η εργασία: ${command} watch ${run_id}`
    : `These needed your yes and were not done, because nobody can be asked here:\n${list}\nThe whole run: ${command} watch ${run_id}`;
}

export const againWords = (goal: string): string =>
  isGreek(goal)
    ? "[Το κείμενο πριν από εδώ κόπηκε και γράφεται ξανά.]"
    : "[The text before this was cut off and is written again.]";
