/**
 * What a question is about, in Greek. The kernel seals its sentence in English, and only its own words are said in Greek here. The chat and the
 * page read this file, so nothing of Node may stand here.
 */

/** The kernel's words about a command: where it runs, then the command, which can be cut. The names are written in quotes. */
const IN_QUOTES = String.raw`"(?:[^"\\]|\\.)*"`;
const RUN = new RegExp(
  `^(?:Run|Start a job of up to (\\d+) h) in (${IN_QUOTES})(?:, folder (${IN_QUOTES}))?: `,
  "u",
);
const CUT = / … and (\d+) more characters$/u;
/** Its words about files: the project, the tool that writes, then the names with their counts, and what is not shown of the lines. */
const FILES = new RegExp(
  `^(?:Change in (${IN_QUOTES}) with ([\\w.:-]+)|Read in (${IN_QUOTES})): `,
  "u",
);
const ABOUT_LINES: readonly (readonly [RegExp, string])[] = [
  [/ and (\d+) more(?=\.|$)/u, " και άλλα $1"],
  [/\. (\d+) of these lines (?:is|are) not shown/u, ". Γραμμές που δεν φαίνονται: $1"],
  [/\. (\d+) of the shown lines (?:is|are) not whole/u, ". Γραμμές που δεν είναι ολόκληρες: $1"],
];

/** The kernel's sentence in Greek. The names and the command are never changed, and a text that is not in the kernel's form stays as it is. */
export function summaryInGreek(summary: string): string {
  const files = FILES.exec(summary);
  if (files !== null) return filesIn(files, summary);
  const [opening, hours, project = "", folder] = RUN.exec(summary) ?? [];
  if (opening === undefined) return summary;
  const begin =
    hours === undefined ? "Εκτέλεση" : `Εργασία έως ${hours} ${hours === "1" ? "ώρα" : "ώρες"}`;
  const place = folder === undefined ? project : `${project}, φάκελος ${folder}`;
  const command = summary.slice(opening.length).replace(CUT, " … και χαρακτήρες ακόμα: $1");
  return `${begin} στο ${place}: ${command}`;
}

function filesIn([opening, changed, tool, read]: RegExpExecArray, summary: string): string {
  // The names of files stand in quotes, and nothing inside of them is a word of the kernel.
  const parts = summary.slice(opening.length).split(new RegExp(`(${IN_QUOTES})`, "u"));
  const names = parts.map((part, at) =>
    at % 2 === 1
      ? part
      : ABOUT_LINES.reduce((text, [from, to]) => text.replace(from, to), part)
          .replace("(new", "(νέο")
          .replace("its lines are not shown", "οι γραμμές του δεν φαίνονται"),
  );
  const begin = read === undefined ? `Αλλαγή στο ${changed} με ${tool}` : `Ανάγνωση στο ${read}`;
  return `${begin}: ${names.join("")}`;
}
