/** The words that speak to the harness, Greek and English, in their plain form (words.ts). An end `*` stands for any end. */

export class WordList {
  readonly #whole = new Set<string>();
  readonly #begins: string[] = [];

  constructor(words: string) {
    for (const word of words.split(/\s+/u).filter((item) => item !== "")) {
      if (word.endsWith("*")) this.#begins.push(word.slice(0, -1));
      else this.#whole.add(word);
    }
  }

  has(plain: string): boolean {
    return this.#whole.has(plain) || this.#begins.some((begin) => plain.startsWith(begin));
  }
}

/** `no` at the start of a sentence. */
export const NO = new WordList("no nope nah οχι μπα");
export const NOT = new WordList("not οχι");
export const AGAIN = new WordList("again ξανα* παλι");
export const INSTEAD = new WordList("instead αντι");
export const WITHOUT = new WordList("without χωρισ διχωσ");
export const ONLY = new WordList("only just μονο μοναχα");
/** Words that forbid what comes after them. `must not` and `do not` end with `not`. */
export const FORBIDS = new WordList(
  "don't dont never stop avoid mustn't shouldn't μη μην δεν ποτε σταματα αποφευγε",
);
/** `must not`, `do not`: the first word of the two. */
export const BEFORE_NOT = new WordList("do must should may shall");
export const ALWAYS = new WordList("always παντα παντοτε");

export const USE = new WordList(
  `use uses using run running take taking call calling import importing install installing put pick choose try
   χρησιμοποι* βαλε βαλεισ βαζε* βαζουμε τρεξε* τρεχε* τρεχουμε παρε παιρνε* καλεσε καλεισ εγκατεστησε`,
);
export const TOUCH = new WordList(
  `touch touching change changing edit editing modify modifying alter rewrite delete deleting remove removing move rename
   πειραζ* πειραξ* αγγιζ* αγγιξ* αλλαζ* αλλαξ* τροποποι* σβην* σβησ* διαγραφ* επεξεργ*
   ξαναπειρα* ξαναγγι* ξανααλλα* ξαναλλα* ξανασβη*`,
);
/** `You should not have changed it.` */
export const TOUCHED = new WordList(
  "touched changed edited modified altered rewritten deleted removed moved renamed",
);
/** These put something away: `drop X and use Y`, `replace X with Y`. */
export const DROP = new WordList(
  "drop remove replace ditch swap βγαλε βγαλτε πεταξε σβησε αντικαταστησε αλλαξε",
);
/** Asks to write something down, and what it is written into. The words that follow are its content and no order. */
export const PUTS = new WordList(
  "add write put insert include mention note document γραψε προσθεσε βαλε σημειωσε αναφερε",
);
export const TEXTS = new WordList(
  "note* comment* readme readme.md docs documentation changelog section paragraph σημειωσ* σχολι* κειμεν* τεκμηριωσ* παραγραφ* ενοτητ*",
);
export const ANSWER = new WordList(
  "answer reply respond speak talk explain say tell απαντ* μιλα* πεσ λεγε εξηγ* γραφε γραψε γραψ",
);
export const WANT = new WordList(
  "want wanted need said meant asked prefer θελω ηθελα ειπα ειπαμε εννοουσα ζητησα προτιμω",
);
export const POLITE = new WordList("could can would will please μπορεισ μπορειτε γινεται");
/** The end of a question that asks for nothing. */
export const TAG = new WordList("ok okay right please ενταξει ναι παρακαλω");
export const WHY = new WordList("why γιατι");
export const WHEN = new WordList("when whenever οταν οποτε");

/** Words of somebody who is content. */
export const CONTENT = new WordList(
  `thanks thank thx great perfect good nice fine cool awesome excellent love like
   μπραβο τελει* ωραι* ευχαριστ* καλα καλο χαρα ενταξει υπεροχ* σουπερ`,
);
/** Words that say that the work is not right. */
export const WRONG = new WordList("wrong incorrect λαθοσ λανθασμεν*");
/** What may stand between the work and `wrong`: `that is wrong`, `αυτό είναι λάθος`. */
export const JUDGES = new WordList(
  "is it's that's are was were all did got ειναι ηταν εκανεσ εκανε βγηκε",
);
/** `Πολύ μεγάλο.` The word before it is also in `πολύ ωραία`, so the size has to follow. */
export const SIZES = new WordList("μεγαλ* μακρ* αναλυτικ* περιπλοκ* long big verbose");
/** Somebody else speaks: `the error says: do not use npm`. */
export const TELLS = new WordList(
  `says writes reads states claims reports tells recommend recommends suggest suggests advises according
   λεει λενε γραφει γραφουν αναφερει ειπε ειπαν προτειν* συνιστ* συμφωνα`,
);
export const TOLD: readonly (readonly string[])[] = [
  ["told", "me"],
  ["told", "us"],
  ["docs", "say"],
  ["people", "say"],
  ["they", "say"],
];
/** The sentence is about another place or another time: `the other project has yarn, not npm`. */
export const ELSEWHERE = new WordList(
  "other another elsewhere previous old had used αλλο αλλη αλλον αλλην αλλοι αλλεσ αλλου παλιο παλια ειχε ειχαν ειχαμε",
);
/** `Show me how … with pnpm instead of npm`: the words after it say what the text is about. */
export const SHOWS = new WordList(
  "show explain describe compare tell δειξε δειξ' εξηγησ* περιγραψ* συγκριν*",
);
/** The person asks for the old state. */
export const TAKE_BACK = new WordList("undo revert αναιρεσε αναιρεση επανεφερε ξεκανε");
export const TOO = new WordList("too shorter longer συντομα συντομοτερα πιο υπερβολικα");
/** Words that hold for one time only. */
export const ONE_TIME = new WordList(
  "today tonight tomorrow yesterday now temporarily once σημερα αποψε αυριο χθεσ εχθεσ τωρα προσωρινα προσ",
);

export const ARTICLES = new WordList(
  "the a an ο η το οι τα τον την τη του τησ των τουσ τισ ενα ενασ εναν μια μιασ",
);
/** What may stand between the two parts of a contrast, or after a name, without being a part of it. */
export const FILLERS = new WordList(
  "please here there παρακαλω εδω εκει ρε ok okay ενταξει anymore ever man dude βρε",
);
const JOINTS = `with in on at for to from of by as than about into per με σε στο στη στην στον στα στισ στουσ για απο κατα
  and or but so because that which if και η αλλα μα οτι πωσ αν επειδη
  it this these those them they you i we he she me my your our us εμεισ εσυ εγω αυτο αυτα αυτον αυτην αυτη αυτοσ μου σου μασ
  is are was were be been has have had do does did will would should could must may let let's it's that's
  ειναι ηταν εχει εχω εχουμε θα να κανε κανεισ κανουμε
  then also really rather more next though μετα επισησ λοιπον ομωσ το πολυ too`;
const JOINT_WORDS = new WordList(JOINTS);

const VERBS = [USE, TOUCH, ANSWER, WANT, POLITE, TAKE_BACK, FORBIDS];
const SIGNS = [NOT, NO, AGAIN, INSTEAD, WITHOUT, ONLY, ALWAYS, WHEN, WHY, WRONG, ONE_TIME, FILLERS];

/** A word without a meaning of its own. */
export const isSmall = (plain: string): boolean => JOINT_WORDS.has(plain) || ARTICLES.has(plain);

/** True for a word that ends a name. */
export function endsName(plain: string): boolean {
  if (isSmall(plain)) return true;
  return [...VERBS, ...SIGNS].some((list) => list.has(plain));
}

/** Everyday phrases with a word such as `no` or `again` that corrects nothing. */
export const HARMLESS: readonly (readonly string[])[] = [
  ...`no problem, no problems, no worries, no thanks, no thank you, no need, no rush, no idea, no doubt, no matter, no hurry,
  never mind, nevermind, not bad, not bad at all, not only, not just, not yet, not sure, no longer, no further,
  thanks again, thank you again, once again, again thanks, again thank you,
  don't worry, don't know, don't mind, do not know, do not mind, don't think, don't care, don't have,
  οχι ευχαριστω, οχι μια χαρα, οχι ολα καλα, οχι καλα, οχι ενταξει, οχι ασχημα, οχι μονο, οχι ακομα, παλι καλα, και παλι ευχαριστω,
  κανενα προβλημα, δεν πειραζει, δεν ξερω, δεν νομιζω, δεν υπαρχει, δεν εχει, δεν εχω, ξανα μπραβο, παλι μπραβο,
  μην ανησυχεισ, μη σε νοιαζει, ευχαριστω παλι, ευχαριστω ξανα, χωρισ βιασυνη, χωρισ προβλημα`
    .split(",")
    .map((phrase) => phrase.trim().split(/\s+/u)),
].sort((a, b) => b.length - a.length);

/** The person speaks of an own mistake. */
export const OWN_MISTAKE: readonly (readonly string[])[] = [
  ["wrong", "of", "me"],
  ["my", "mistake"],
  ["my", "fault"],
  ["my", "bad"],
  ["i", "was", "wrong"],
  ["λαθοσ", "μου"],
  ["δικο", "μου", "λαθοσ"],
];

/** Not what was asked for. */
export const NOT_ASKED: readonly (readonly string[])[] = [
  ["not", "what", "i"],
  ["δεν", "ζητησα"],
  ["δεν", "σου", "ζητησα"],
  ["δεν", "ειπα"],
  ["δεν", "ηθελα"],
];

/** `That should have been pnpm`: it was not, and the name that follows is what was wanted. */
export const SHOULD_HAVE: readonly (readonly string[])[] = [
  ["should", "have", "been"],
  ["should've", "been"],
  ["was", "supposed", "to", "be"],
  ["επρεπε", "να", "ειναι"],
  ["επρεπε", "να", "ηταν"],
];

/** The same work once more, in one word. */
export const REDO: readonly (readonly string[])[] = [
  ["rewrite", "it"],
  ["rewrite", "this"],
  ["redo", "it"],
  ["redo", "this"],
];

/** The person has said it before. */
export const INSISTS: readonly (readonly string[])[] = [
  ["i", "said"],
  ["i", "told", "you"],
  ["i", "asked"],
  ["as", "i", "said"],
  ["ειπα"],
  ["ειπαμε"],
  ["σου", "ειπα"],
  ["σου", "εχω", "πει"],
];

/** From now on. */
export const STANDING: readonly (readonly string[])[] = [
  ["from", "now", "on"],
  ["every", "time"],
  ["in", "this", "project"],
  ["καθε", "φορα"],
  ["απο", "εδω", "και", "περα"],
  ["απο", "δω", "και", "περα"],
  ["απο", "εδω", "και", "μπροσ"],
  ["σε", "αυτο", "το", "project"],
  ["στο", "project", "αυτο"],
];

/** All comments of a project. `A comment` is one new thing. */
export const COMMENTS = new WordList("comments docstrings σχολια σχολιων");
/** These add something new, which then has a language. */
export const NEW = new WordList("add include insert προσθεσε προσθετε βαλε προσθεστε");
/** These say how the comments have to be, and do not only tell how some are. */
export const ORDERS = new WordList(
  `write writing written rewrite keep use make must should need want wanted prefer always only
   γραφε γραφετε γραφουμε γραφεισ γραφονται γραψε γραψτε γραψεισ ξαναγραψε κρατα κρατησε κανε θελω ηθελα προτιμω
   να πρεπει επρεπε παντα μονο`,
);
/** Words for what belongs to the project: the comments there are those of the code. */
export const OURS = new WordList(
  "code codebase project repo repository we our here κωδικα εργου εργο προγραμματοσ εμεισ μασ εδω",
);
/** What else stands in a sentence about the comments of a project, and tells nothing. */
export const BESIDE = new WordList(
  `comments docstrings greek english σχολια σχολιων ελληνικα αγγλικα files functions αρχεια αρχειων συναρτησεισ συναρτησεων
   no nope the a all any every your this it they them these i you let let's is are be been have has had to of in for on from
   now next time future again please can could will would said told asked meant but so and also too fix ok okay
   οχι ο η το οι τα τον την των του τησ τισ ολα ολων ολεσ καθε αυτο αυτα αυτοι εγω εσυ σου μου ειναι θα σε στο στα στον στη στην στισ στουσ
   απο δω και περα μπροσ εξησ επομενη φορα τωρα ξανα παλι παρακαλω μπορεισ ειπα ειπαμε ζητησα αλλα μα λοιπον επισησ
   διορθωσε διορθωστε ρε βρε ενταξει`,
);

export const LANGUAGES: { readonly [plain: string]: "el" | "en" } = {
  greek: "el",
  ελληνικα: "el",
  english: "en",
  αγγλικα: "en",
};

export const UNITS: { readonly [plain: string]: "lines" | "sentences" | "words" } = {
  line: "lines",
  lines: "lines",
  γραμμη: "lines",
  γραμμεσ: "lines",
  sentence: "sentences",
  sentences: "sentences",
  προταση: "sentences",
  προτασεισ: "sentences",
  word: "words",
  words: "words",
  λεξη: "words",
  λεξεισ: "words",
};
/** Numbers as words, up to ten. */
export const NUMBERS: { readonly [plain: string]: number } = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  μια: 1,
  μιασ: 1,
  δυο: 2,
  τρεισ: 3,
  τρια: 3,
  τεσσερισ: 4,
  τεσσερα: 4,
  πεντε: 5,
  εξι: 6,
  εφτα: 7,
  επτα: 7,
  οκτω: 8,
  οχτω: 8,
  εννεα: 9,
  εννια: 9,
  δεκα: 10,
};
/** What may stand after a limit: `two sentences max`. */
export const MOST: readonly (readonly string[])[] = [
  ["max"],
  ["maximum"],
  ["at", "most"],
  ["το", "πολυ"],
  ["μαξιμουμ"],
];
/** The words before the number of a limit. */
export const AT_MOST: readonly (readonly string[])[] = [
  ["at", "most"],
  ["no", "more", "than"],
  ["not", "more", "than"],
  ["max"],
  ["maximum"],
  ["up", "to"],
  ["το", "πολυ"],
  ["μεχρι"],
  ["μαξιμουμ"],
  ["οχι", "πανω", "απο"],
];
