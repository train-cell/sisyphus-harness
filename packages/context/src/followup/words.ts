/**
 * The words that decide what a short message means, in Greek and English. They are compared without accents and capitals,
 * and Greek endings are left open, so that one line covers the forms of a verb.
 */

/** Small letters without accents, with one sigma, and one space between the words. */
export function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ς/g, "σ")
    .replace(/\s+/g, " ")
    .trim();
}

/** `^` and `$` mean the borders of a word, also for Greek letters, which `\b` does not know. */
function rule(...alternatives: string[]): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}_])`, "u");
}

/** The user leaves the project: "Πάμε στο X", "switch to X". The name comes from the projects and is checked apart. */
export const SWITCH = rule(
  "παμε(?= (?:στ|σε))",
  "πηγαινε(?= (?:στ|σε))",
  "πηγαινουμε(?= (?:στ|σε))",
  "περνα(?:με)?(?= (?:στ|σε))",
  "γυρνα(?:με)?(?= (?:στ|σε))",
  "γυρισε(?= (?:στ|σε))",
  "αλλα(?:ξε|ζουμε|ξουμε) (?:project|εργο|φακελο)",
  "δουλε(?:ψε|ψουμε|υουμε)(?= (?:στ|σε|τωρα))",
  "(?:switch|change|move|go|jump)(?: back| over)? to",
  "(?:switch|change) (?:the )?project",
  "work (?:on|in)",
);

export const NOT = rule("μην?", "δεν?", "οχι", "don['’]?t", "do not", "not", "never", "no");

/** Another project, without its name. */
export const OTHER_PROJECT = rule(
  "αλλ(?:ο|ου) (?:project|εργο|repo|repository|αποθετηριο|φακελο)",
  "(?:the )?other (?:project|repo|repository|folder)",
  "another (?:project|repo|repository|folder)",
);

/** A question that chooses between two things. The user asks us, and we have to ask back. */
export const WHICH = rule(
  "ποι[οαε](?:νε|υσ|σ|ν)? απο τ(?:α|ουσ|ισ) (?:δυο|τρια|τρεισ|αλλα)",
  "which (?:one|of (?:the )?(?:two|three|them|those|these))",
);

const VERBS = "(?:αλλαξεισ|αλλαζεισ|πειραξεισ|πειραζεισ|αγγιξεισ|αγγιζεισ|γραψεισ|γραφεισ)";
/** "Nothing else" and "no changes to the API" are limits for one thing, and not the end of all changes. */
const AT_ALL = "(?! (?:else|αλλο|to|in|σε|στ\\p{L}+)(?!\\p{L}))";
/** For the same reason the sentence has to end behind a verb that names nothing. */
const ENDS = "(?= ?(?:$|[.,;!]))";

/** Nothing may be changed from now on. */
export const READ_ONLY = rule(
  `χωρισ (?:καμια |καμμια )?αλλαγ(?:η|εσ)${AT_ALL}`,
  `καμμ?ια αλλαγη${AT_ALL}`,
  `(?:χωρισ να|μην?) ${VERBS}(?: (?:τιποτ[αε]|κατι)${AT_ALL}|${ENDS})`,
  "μονο (?:διαβασε|διαβασμα|δεσ|κοιτα|αναγνωση)",
  "απλα (?:διαβασε|δεσ|κοιτα)",
  `(?:διαβασε|δεσ|κοιτα) μονο${ENDS}`,
  `without (?:any )?(?:changes|changing anything|touching anything)${AT_ALL}`,
  `(?:do not|don['’]?t) (?:change|touch|edit|write|modify)(?: anything${AT_ALL}|${ENDS})`,
  `change nothing${AT_ALL}`,
  `no (?:more )?changes${AT_ALL}`,
  "read[- ]only",
  "(?:just|only) (?:look|read)",
);

/** Something has to be changed. */
export const CHANGE = rule(
  "αλλαξε(?: ?το| ?τα| ?την| ?τον)?",
  "διορθωσε(?: ?το| ?τα| ?την| ?τον)?",
  "φτιαξε(?: ?το| ?τα| ?την| ?τον)?",
  "γραψε(?: ?το| ?τα| ?την| ?τον)?",
  "σβησε(?: ?το| ?τα| ?την| ?τον)?",
  "προσθεσε",
  "μετονομασε",
  "(?:change|fix|edit|write|rewrite|delete|remove|rename|add|update|apply)",
);

export const FILE = rule(
  "αρχει(?:ο|α|ου)",
  "(?:το|τα) (?:τεστ|test|tests)",
  "(?:the |this |that |same )?files?",
  "the tests?",
);
const SAME = "(?:ιδι[οαε]σ?|same|this|αυτ[οηα]ν?)";
export const SAME_FILE = rule(
  `${SAME} (?:το |τα )?(?:αρχει(?:ο|α)|files?)`,
  "(?:αρχει(?:ο|α)) (?:αυτ[οα])",
);
export const SAME_PROJECT = rule(
  `${SAME} (?:το |τη |την )?(?:branch|κλαδο|project|εργο|repo|repository|commit)`,
);

/** "και το όριο;", "and the limit?": a thing of the project, named without a verb. */
export const AND_THE =
  /^(?:και|κι|and|what about) (?:το|τη|την|τον|ο|η|οι|τα|τισ|τουσ|the) ([\p{L}\p{N}_ -]+?) ?[;?]?$/u;

/** The message begins with the wish to go on, so it belongs to the open task, however long it is. */
export const GOES_ON =
  /^(?:(?:ναι|ενταξει|οκ|ωραια|ok|okay|yes|sure)[,.!]? )?(?:συνεχισε|συνεχιζε|προχωρα|προχωρησε|continue|go on|go ahead|carry on|keep going|proceed)(?!\p{L})/u;

/**
 * The language of the answers, when the user names it: beside a word for speaking, or alone. "Write the README in English"
 * is about a file.
 */
function spokenIn(language: string): RegExp {
  const speak =
    "(?:απαντα\\p{L}*|μιλα\\p{L}*|πεσ|λεγε|εξηγησε|συνεχισε|answer|reply|respond|speak|talk|explain|continue)";
  const into = "(?:στα|σε|in|into|to)";
  const alone = `(?:${into} )?${language}(?: (?:παρακαλω|please))?[.!]?`;
  return new RegExp(
    `${
      rule(
        `${speak}(?: \\p{L}+){0,3}? ${into} ${language}`,
        `(?:${speak}|γραψε|γραφε|write)(?: μου| to me)?(?: ${into})? ${language}`,
      ).source
    }|^${alone}$`,
    "u",
  );
}
export const IN_GREEK = spokenIn("(?:ελληνικα|greek)");
export const IN_ENGLISH = spokenIn("(?:αγγλικα|english)");
