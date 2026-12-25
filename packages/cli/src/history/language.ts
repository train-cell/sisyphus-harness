/** The language of the person: what the harness says about its own changes comes in Greek and in English (decision D40). */
export type Language = "en" | "el";

/** As every program of this computer finds it: the first of the three that says something. */
export function languageOf(env: Readonly<Record<string, string | undefined>>): Language {
  const said = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  return /^el(?:[_.@-]|$)/i.test(said) ? "el" : "en";
}
