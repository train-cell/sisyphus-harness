/**
 * What sort of work a goal asks for (plan H8: "Use observed task shape", and no model is asked for it). The words of the person decide, in
 * Greek and in English. A wrong guess only picks another row of the table: `--kind` says it better, and `explain` shows which one was taken.
 */
import type { Language, Risk, TaskClass } from "./route.ts";

export const TASK_CLASSES = [
  "question",
  "small_edit",
  "bug_fix",
  "feature",
  "refactor",
  "review",
  "research",
  "bulk",
] as const satisfies readonly TaskClass[];

export const isTaskClass = (text: string): text is TaskClass =>
  (TASK_CLASSES as readonly string[]).includes(text);

/** Beginnings of words, without accents. A mark at the end of one says that it has to be the whole word. */
const WORDS = {
  asks: "what$ why$ how$ where$ when$ which$ who$ is$ are$ does$ did$ can$ should$ explain describe τι$ γιατι$ πως$ που$ ποτε$ ποιος$ ποια$ ποιο$ ποιες$ ποσ εξηγησ περιγραψ υπαρχ",
  repairs: "fix$ fixes$ fixed$ fixing$ bug regression debug διορθω επιδιορθω",
  broken:
    "broken breaks crash fails failing failure wrong$ σφαλμα σφαλματ χαλα κρασαρ αποτυγχαν λαθος$ λαθη$ δουλευει$",
  review: "review audit critique inspect αξιολογ ελεγξ επιθεωρ ελεγχ",
  refactor:
    "refactor rename restructur simplif extract cleanup tidy reorgani αναδιαρθρω μετονομα απλοποι καθαρισ αναδιοργαν",
  feature:
    "add$ adds$ implement build$ create support$ introduce write$ develop προσθε υλοποι φτιαξ δημιουργ γραψ αναπτυξ",
  small_edit:
    "change$ update set$ typo wording bump replace remove αλλαξ ενημερω βαλ$ βαλε$ τυπογραφικ αντικατα αφαιρ",
  research:
    "compare investigat research explore find$ search summari συγκρι ερευν ψαξ βρες$ διερευν συνοψ",
  many: "every$ each$ throughout everywhere καθε$ παντου$ ολα$ ολες$ ολους$",
  risky:
    "secur passwor secret credential token$ auth$ authent authoris authoriz login payment billing invoice migrat production deploy encrypt permission privac drop$ delete wipe ασφαλ κωδικ μυστικ συνδεσ πληρωμ χρεωσ τιμολογ μεταπτωσ μεταναστευσ παραγωγ κρυπτογραφ δικαιωμα διαγραφ διαγραψ σβησ",
} as const;
type Group = keyof typeof WORDS;

const PATTERNS = Object.fromEntries(
  Object.entries(WORDS).map(([group, words]) => {
    const any = words
      .split(" ")
      .map((word) => (word.endsWith("$") ? word.slice(0, -1) : `${word}\\p{L}*`));
    return [group, new RegExp(`(?<![\\p{L}\\p{N}])(?:${any.join("|")})(?![\\p{L}\\p{N}])`, "u")];
  }),
) as Readonly<Record<Group, RegExp>>;

/** Whoever writes a review does it, and whoever adds a review page or a check writes code. */
const WRITES = /(?<!\p{L})(?:write|γραψ\p{L}*)(?!\p{L})/gu;
const makes = (text: string): boolean =>
  (["feature", "refactor", "small_edit"] as const).some((group) =>
    PATTERNS[group].test(text.replace(WRITES, "")),
  );

const FIRST_WORD = /^[^\p{L}]*(\p{L}+)/u;
/** A wish in the form of a question. */
const POLITE =
  /^\P{L}*(?:(?:can|could|would|will) you|(?:θα )?μπορ\p{L}* να|θελω να|please|παρακαλω)(?: μ(?:ου|ας))?(?!\p{L})/u;
/** The person says that nothing may change. "Do not change the tests" is about something else, and so is "do not change anything else". */
const ONLY_LOOKS =
  /(?<!\p{L})(?:(?:do not|don['’]t|without) (?:chang|edit|modify|touch)\p{L}* any(?:thing|\P{L}+files?)|(?:μην?|χωρις να) (?:αλλαξ|πειραξ)\p{L}* (?:τιποτα|καν(?:ενα|ενα απο τα) αρχει\p{L}*))(?!\p{L})(?!\P{L}+(?:else|other|outside|except|besides|αλλο|εκτος|εξω|περα)(?!\p{L}))/u;
/** Longer goals say much that is not the task itself. */
const MOST_READ = 4_000;

/** The goal in small letters without accents, so that `Διόρθωσε` and `διορθωσε` are one word. */
const plainOf = (goal: string): string =>
  goal.slice(0, MOST_READ).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().normalize("NFC");

/** What stands in brackets behind the last words, such as the marks of the pictures that go along. */
const MARKS_BEHIND = /(?:\s*\[[^[\]\n]*\])+\s*$/u;

/** In Greek a question ends with a semicolon, which has two forms in Unicode. */
function endsAsQuestion(text: string): boolean {
  const last = text.replace(MARKS_BEHIND, "").trimEnd().at(-1) ?? "";
  return last === "?" || (";\u037e".includes(last) && /\p{Script=Greek}/u.test(text));
}

/** `changes` is false when the run may change nothing, as for a plan. */
export function kindOf(goal: string, changes: boolean): TaskClass {
  const plain = plainOf(goal);
  const text = plain.replace(POLITE, "");
  const has = (group: Group) => PATTERNS[group].test(text);
  const first = FIRST_WORD.exec(text)?.[1] ?? "";
  const isWish = text !== plain;
  // Whoever begins with something new also says what may go wrong in it: "Add a message for when the login fails" repairs nothing.
  const isRepair = has("repairs") || (has("broken") && !PATTERNS.feature.test(first));
  const isQuestion = PATTERNS.asks.test(first) || (!isWish && endsAsQuestion(text));
  if (isQuestion) return has("review") ? "review" : "question";
  const review = text.search(PATTERNS.review);
  if (review >= 0 && !isRepair && !makes(text.slice(0, review))) return "review";
  // Whoever begins with a change wants it, whatever has to stay as it is.
  const isChange = PATTERNS.repairs.test(first) || makes(first);
  if (!changes || (!isChange && ONLY_LOOKS.test(text))) return "research";
  if (has("many") && (has("refactor") || has("small_edit") || has("feature"))) return "bulk";
  if (isRepair) return "bug_fix";
  for (const kind of ["refactor", "feature", "small_edit", "research"] as const)
    if (has(kind)) return kind;
  // Nothing says it. The kind that asks for most proof is the careful one.
  return "feature";
}

/** Orders in English, each as the first word of a sentence or behind an "and". "Do" alone begins a question. */
const ORDER_EN =
  "(?:fix|repair|resolve|solve|debug|correct|add|implement|build|create|introduce|write|develop|refactor|rename|restructure|simplify|" +
  "extract|tidy|clean|change|edit|modify|improve|update|upgrade|set|bump|replace|remove|delete|move|rewrite|convert|translate|apply|save|" +
  "make|do (?:it|that|this|so))(?!\\p{L})";
/** The same in Greek. The ending tells an order from "it adds". What was cut has a mark: `φτιάξ' το`. */
const ORDER_EL =
  "(?:(?:επι)?διορθωσ|λυσ|προσθεσ|υλοποιησ|φτιαξ|δημιουργησ|(?:ξανα)?γραψ|αναπτυξ|αλλαξ|ενημερωσ|αναβαθμισ|βαλ|αντικαταστησ|αφαιρεσ|" +
  "μετονομασ|απλοποιησ|καθαρισ|αναδιοργανωσ|αναδιαρθρωσ|βελτιωσ|μεταφρασ|μετατρεψ|μετακινησ|εφαρμοσ|αποθηκευσ|σωσ|σβησ|διαγραψ|καν)" +
  "(?:(?:ε|τε)(?!\\p{L})|['’])";
/** What may stand before an order in its sentence. */
const BEFORE_ORDER =
  "(?:(?:and|then|now|also|please|just|if so|if yes|και|κι|μετα|υστερα|τοτε|τωρα|απλα|παρακαλω|αν ναι|αν γινεται)[,\\s]\\s{0,9})";
const ORDER = new RegExp(
  [
    // A new sentence, a new line or a point of a list.
    `(?:^|[.!?;\\u037e\\n])[\\s\\d.)*•-]{0,9}${BEFORE_ORDER}{0,3}(?:${ORDER_EN}|${ORDER_EL})`,
    `(?<!\\p{L})(?:και|κι|μετα) (?:μετα |υστερα )?${ORDER_EL}`,
    // "What reads and writes" and "copy and move" order nothing: behind an "and" the order says to what.
    `(?<!\\p{L})(?:and|then) (?:then )?${ORDER_EN} (?:it|them|that|this|these|those|the|what|all|any|every|a|an)(?!\\p{L})`,
  ].join("|"),
  "u",
);
/** A wish that looks like a question: "Why not rename it?" */
const SUGGESTS =
  /^\P{L}{0,9}(?:why not|why don['’]t (?:you|we)|how about|what about|γιατι δεν (?=\p{L}+(?:ουμε|εις)(?!\p{L}))|τι θα ελεγες να) ?/u;
const SUGGESTED =
  /^(?:(?:add|build|chang|creat|delet|fix|implement|mak|mov|remov|renam|replac|rewrit|simplify|updat|writ)(?:e|ing)?|(?:αλλα[ζξ]|αφαιρ|βα[ζλ]|γρα[φψ]|διορθω|προσθετ|προσθεσ|σβη[νσ]|φτια[χξ])\p{L}*)(?!\p{L})/u;

/**
 * Whether a goal that begins as a question has an order in it as well: "Why does it fail? Fix it." Its kind is that of its first words. Whoever
 * would leave out a proof because somebody only asks looks here too.
 */
export function ordersChange(goal: string): boolean {
  // Between a question and its order can stand a whole log.
  const text =
    goal.length <= 2 * MOST_READ
      ? plainOf(goal.slice(0, MOST_READ)) + plainOf(goal.slice(MOST_READ))
      : `${plainOf(goal)}\n${plainOf(goal.slice(-MOST_READ))}`;
  if (ORDER.test(text)) return true;
  const wish = text.replace(SUGGESTS, "");
  return wish !== text && SUGGESTED.test(wish);
}

/** `places` are files and folders that the person has named. A change of the login is a risk also when the words do not say so. */
export function riskOf(goal: string, places: readonly string[]): Risk {
  const said = [goal, ...places.map((place) => place.replace(/[^\p{L}\p{N}]+/gu, " "))];
  return said.some((text) => PATTERNS.risky.test(plainOf(text))) ? "high" : "low";
}

/** Names of files and commands are in Latin letters in every language, so a few of them make no Greek goal a mixed one. */
export function languageOf(goal: string): Language {
  const words =
    goal
      .slice(0, MOST_READ)
      .normalize("NFC")
      .match(/(?<![\p{L}\p{N}_./-])\p{L}{2,}(?![\p{L}\p{N}_/(-]|\.\p{L})/gu) ?? [];
  const greek = words.filter((word) => /\p{Script=Greek}/u.test(word)).length;
  if (greek === 0) return "en";
  return greek * 3 >= words.length * 2 ? "el" : "mixed";
}
