/** Greek and English words for times and days, as they look after `fold`. */

/** Small letters without accents. Every sign keeps its place, so a place in the folded text is the same place in the text. */
export function fold(text: string): string {
  return Array.from({ length: text.length }, (_, index) => {
    const sign = text.charAt(index);
    const plain = sign.normalize("NFD").charAt(0).toLowerCase();
    if (plain === "ς") return "σ";
    return plain.length === 1 ? plain : sign;
  }).join("");
}

/** A word with nothing of another word around it. */
export const word = (source: string): string =>
  `(?<![\\p{L}\\p{N}])(?:${source})(?![\\p{L}\\p{N}])`;

const NUMBERS: Record<string, number> = {
  "ενα|μια|ενασ|one|an|a": 1,
  "δυο|two": 2,
  "τρεισ|τρια|three": 3,
  "τεσσερισ|τεσσερα|four": 4,
  "πεντε|five": 5,
  "εξι|six": 6,
  "επτα|εφτα|seven": 7,
  "οκτω|οχτω|eight": 8,
  "εννεα|εννια|nine": 9,
  "δεκα|ten": 10,
  "εντεκα|ενδεκα|eleven": 11,
  "δωδεκα|twelve": 12,
  "δεκαπεντε|fifteen": 15,
  "εικοσι|twenty": 20,
  "τριαντα|thirty": 30,
  "σαραντα πεντε|forty-five|forty five": 45,
  μιαμιση: 1.5,
  δυομισι: 2.5,
};
/** "a" and "an" count something only when its unit follows, so they are no hours. */
const HOUR_WORDS = Object.keys(NUMBERS).filter((names) => (NUMBERS[names] ?? 0) <= 12);
export const NUMBER = `[0-9]{1,4}|${Object.keys(NUMBERS).join("|")}`;
export const HOUR = `[0-9]{1,2}|${HOUR_WORDS.join("|").replace("|an|a|", "|")}`;

export function numberOf(text: string): number {
  if (/^[0-9]+$/.test(text)) return Number(text);
  const found = Object.entries(NUMBERS).find(([names]) => names.split("|").includes(text));
  return found?.[1] ?? Number.NaN;
}

const WEEKDAYS = [
  "κυριακη|κυριακησ|κυριακεσ|sundays?|sun",
  "δευτερα|δευτερασ|δευτερεσ|mondays?|mon",
  "τριτη|τριτησ|τριτεσ|tuesdays?|tues|tue",
  "τεταρτη|τεταρτησ|τεταρτεσ|wednesdays?|wed",
  "πεμπτη|πεμπτησ|πεμπτεσ|thursdays?|thurs|thur|thu",
  "παρασκευη|παρασκευησ|παρασκευεσ|fridays?|fri",
  "σαββατο|σαββατου|σαββατα|saturdays?|sat",
];
/** "sat" and "sun" are words of their own, so they need another sign of a list of days before them. */
export const WEEKDAY = WEEKDAYS.join("|").replace(
  /\|(sun|sat)(?=\||$)/g,
  "|(?<=(?:every|each|on|and|to|through|[,&-]) ?)$1",
);
export const PLURAL_DAY = /(δευτερεσ|τριτεσ|τεταρτεσ|πεμπτεσ|παρασκευεσ|σαββατα|κυριακεσ|days)$/;

/** 0 is Sunday. */
export const weekdayOf = (text: string): number =>
  WEEKDAYS.findIndex((names) => new RegExp(`^(?:${names})$`, "u").test(text));

const MONTHS = [
  "ιανουαρι\\p{L}*|γεναρη\\p{L}*|january|jan",
  "φεβρουαρι\\p{L}*|φλεβαρη\\p{L}*|february|feb",
  "μαρτι\\p{L}*|μαρτη|march|mar",
  "απριλι\\p{L}*|απριλη|april|apr",
  "μαιοσ|μαιου|μαιο|μαη|may",
  "ιουνι\\p{L}*|ιουνη|june|jun",
  "ιουλι\\p{L}*|ιουλη|july|jul",
  "αυγουστ\\p{L}*|august|aug",
  "σεπτεμβρ\\p{L}*|september|sept|sep",
  "οκτωβρ\\p{L}*|οχτωβρ\\p{L}*|october|oct",
  "νοεμβρ\\p{L}*|νοεμβρη|november|nov",
  "δεκεμβρ\\p{L}*|december|dec",
];
export const MONTH = MONTHS.join("|");

/** 1 is January. */
export const monthOf = (text: string): number =>
  MONTHS.findIndex((names) => new RegExp(`^(?:${names})$`, "u").test(text)) + 1;

export type DayPart = "morning" | "noon" | "afternoon" | "evening";

const PARTS: Record<DayPart, string> = {
  morning: "πρωι|πρωινο|morning",
  noon: "μεσημερι|noon|midday",
  afternoon: "απογευμα|afternoon",
  evening: "βραδυ|νυχτα|evening|night",
};
export const PART = Object.values(PARTS).join("|");

export function partOf(text: string): DayPart | undefined {
  const names = Object.keys(PARTS) as DayPart[];
  return names.find((name) => new RegExp(word(PARTS[name]), "u").test(text));
}

export const EVERY = "καθε|every|each";
/** Words beside a schedule that change nothing in it. */
export const FILLERS = new Set(
  (
    "και απο το τα τη την τον τισ του τησ των στο στη στην στισ στα σε η ο οι κατα γυρω περιπου ακριβωσ ωρα ωρεσ παρακαλω θυμισε μου να " +
    "ξεκινωντασ and at on the a an in of for from by about around exactly sharp please remind me to local time starting"
  ).split(" "),
);
/** Small words before a day: "on the", "την επόμενη". */
export const BEFORE_DAY = `${EVERY}|την|τη|τισ|τον|το|τα|στισ|στην|στη|στο|στα|on|the|next|this|επομεν\\p{L}*|ερχομεν\\p{L}*|αυτ(?:η|ην|ο|οσ)`;
export const ORDINAL = "η|ησ|ην|st|nd|rd|th";

/** The places that a clock is named after, as `fold` leaves them: "tokyo", "new york". */
const PLACES = new Set([
  ...["eastern", "central", "mountain", "pacific", "greenwich", "universal"],
  ...Intl.supportedValuesOf("timeZone").map((zone) =>
    fold(zone.split("/").at(-1)?.replaceAll("_", " ") ?? ""),
  ),
]);
export const isPlace = (text: string): boolean => PLACES.has(text);
