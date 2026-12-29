/** The notes of the memory in words, in English and in Greek: the list, one note, and the questions about it. */
import { BRAND } from "@harness/protocol";
import { oneLine, visible } from "@harness/tools";
import type { Language } from "../history/language.ts";
import type { NoteHit, NoteList, SeenNote, Standing } from "../work/notes.ts";
import { count, facts, fit, type Look, localTime, table, wrapped } from "./look.ts";

const run = BRAND.command;
/** Of the files that could not be read. The rest is counted. */
const MOST_UNREAD = 3;

const EN = {
  standing: { waits: "? waits", counts: "  counts", ended: "- ended" } as Record<Standing, string>,
  layers: {
    working: "working",
    episodic: "episodic",
    semantic: "semantic",
    procedural: "procedural",
  } as Readonly<Record<string, string>>,
  switches: {
    "tools.recall": "looks for a note while it works",
    "tools.past": "looks into earlier conversations",
    "tools.note": "proposes a note, and a fact waits for your yes",
  } as Readonly<Record<string, string>>,
  on: "on",
  off: "off",
  remembers: "What the harness may do by itself:",
  toSwitch: "Switch one on with:",
  none: (project: string, id: string) =>
    `${project} has no notes yet. One that you write yourself has the line "project: ${id}" in its header.`,
  notes: (all: number, waiting: number, project: string) =>
    `${count(all, "note")} of ${project}${waiting === 0 ? "" : `, ${waiting} ${waiting === 1 ? "waits" : "wait"} for your yes`}:`,
  leftOut: (n: number) => `and ${n} more: --limit N shows more`,
  toDecide: "To read one and decide:",
  unread: (n: number) => `! ${count(n, "file")} could not be read:`,
  nothing: (words: string) => `No note that a run may find has the words "${words}".`,
  disagrees: (others: string) => `! it says something else than ${others}, and both count`,
  settle: `Only one of them can be right: ${run} memory forget NOTE takes the wrong one away, or write "replaces: NOTE" into the header of the right one and confirm it.`,
  names: {
    id: "name",
    file: "file",
    kind: "kind",
    standing: "stands",
    from: "counts from",
    to: "until",
    by: "written by",
  },
  you: "you",
  ask: {
    confirm: "Shall it count from now on?",
    refuse: "Shall it stay away from every answer?",
    forget: "Forget it? The file goes too, and it does not come back",
  },
  done: {
    confirm: (title: string) => `${title}: it counts now`,
    refuse: (title: string) => `${title}: refused. The file stays, and no answer uses it`,
    forget: (title: string) => `${title}: forgotten. It does not come back`,
  },
  unchanged: "nothing was changed",
  addYes: "nobody is here to answer, so nothing was changed. --yes says yes to what stands above",
  why: "the person said no",
};

const EL: typeof EN = {
  standing: { waits: "? περιμένει", counts: "  ισχύει", ended: "- έληξε" },
  layers: {
    working: "εργασίας",
    episodic: "ημέρας",
    semantic: "γεγονός",
    procedural: "τρόπος",
  },
  switches: {
    "tools.recall": "ψάχνει σημειώσεις όσο δουλεύει",
    "tools.past": "κοιτά παλιότερες συνομιλίες",
    "tools.note": "προτείνει σημείωση, και ένα γεγονός περιμένει το ναι σου",
  },
  on: "ναι",
  off: "όχι",
  remembers: "Τι μπορεί να κάνει μόνο του:",
  toSwitch: "Ανοίγεις ένα με:",
  none: (project, id) =>
    `Το ${project} δεν έχει σημειώσεις ακόμη. Όποια γράψεις μόνος σου έχει στην κεφαλή της τη γραμμή "project: ${id}".`,
  notes: (all, waiting, project) =>
    `${all === 1 ? "1 σημείωση" : `${all} σημειώσεις`} του ${project}${waiting === 0 ? "" : `, ${waiting} ${waiting === 1 ? "περιμένει" : "περιμένουν"} το ναι σου`}:`,
  leftOut: (n) => `και ${n} ακόμη: το --limit N δείχνει περισσότερες`,
  toDecide: "Για να διαβάσεις μία και να αποφασίσεις:",
  unread: (n) => `! ${n === 1 ? "1 αρχείο δεν διαβάστηκε" : `${n} αρχεία δεν διαβάστηκαν`}:`,
  nothing: (words) =>
    `Καμία σημείωση που μπορεί να βρει μια εργασία δεν έχει τις λέξεις «${words}».`,
  disagrees: (others) => `! λέει κάτι άλλο από: ${others}, και ισχύουν και οι δύο`,
  settle: `Μόνο μία μπορεί να είναι σωστή: με ${run} memory forget NOTE φεύγει η λάθος, ή γράψε «replaces: NOTE» στην κεφαλή της σωστής και επιβεβαίωσέ την.`,
  names: {
    id: "όνομα",
    file: "αρχείο",
    kind: "είδος",
    standing: "κατάσταση",
    from: "ισχύει από",
    to: "έως",
    by: "την έγραψε",
  },
  you: "εσύ",
  ask: {
    confirm: "Να ισχύει από εδώ και πέρα;",
    refuse: "Να μείνει έξω από κάθε απάντηση;",
    forget: "Να ξεχαστεί; Φεύγει και το αρχείο, και δεν γυρίζει πίσω",
  },
  done: {
    confirm: (title) => `${title}: ισχύει τώρα`,
    refuse: (title) =>
      `${title}: δεν έγινε δεκτή. Το αρχείο μένει, και καμία απάντηση δεν τη χρησιμοποιεί`,
    forget: (title) => `${title}: ξεχάστηκε, και δεν γυρίζει πίσω`,
  },
  unchanged: "δεν άλλαξε τίποτα",
  addYes:
    "κανείς δεν είναι εδώ να απαντήσει, άρα δεν άλλαξε τίποτα. Το --yes λέει ναι σε όσα γράφονται πιο πάνω",
  why: "ο άνθρωπος είπε όχι",
};

export type NoteWords = typeof EN;
export const noteWords = (language: Language): NoteWords => (language === "el" ? EL : EN);

export function notesText(
  { remembers, notes, left_out, waiting, unread }: NoteList,
  {
    words,
    project,
    look,
  }: {
    words: NoteWords;
    project: { readonly project_id: string; readonly display_name: string };
    look: Look;
  },
): string {
  const { width } = look;
  const switches = Object.entries(remembers).map(([flag, isOn]) => [
    `  ${isOn ? words.on : words.off}`,
    flag,
    words.switches[flag] ?? "",
  ]);
  const off = Object.keys(remembers).find((flag) => remembers[flag] === false);
  const all = notes.length + left_out;
  // Those that wait stand first.
  const [first] = notes;
  return [
    words.remembers,
    table(switches, width),
    ...(off === undefined ? [] : [words.toSwitch, `  ${run} flags set ${off} on`]),
    "",
    ...(all === 0
      ? [wrapped(words.none(project.display_name, project.project_id), width)]
      : [
          words.notes(all, waiting, project.display_name),
          table(
            notes.map((note) => [
              words.standing[note.standing],
              fit(note.note_id, 28),
              words.layers[note.layer] ?? note.layer,
              localTime(note.updated_at),
              note.title,
            ]),
            width,
          ),
          ...(left_out > 0 ? [words.leftOut(left_out)] : []),
          ...(first === undefined
            ? []
            : [
                words.toDecide,
                ...["show", ...(waiting > 0 ? ["confirm"] : []), "forget"].map(
                  (verb) => `  ${run} memory ${verb} ${first.note_id}`,
                ),
              ]),
        ]),
    ...(unread.length === 0
      ? []
      : [
          look.warn(words.unread(unread.length)),
          ...unread
            .slice(0, MOST_UNREAD)
            .map(({ rel_path, reason }) => `  ${fit(`${rel_path}: ${reason}`, width - 2)}`),
        ]),
  ].join("\n");
}

/** What is known of a note beside its text. */
export const noteFacts = (note: SeenNote, words: NoteWords): (readonly [string, string])[] => [
  [words.names.id, oneLine(note.note_id, 200)],
  [words.names.file, oneLine(note.rel_path, 1_000)],
  [words.names.kind, words.layers[note.layer] ?? note.layer],
  [words.names.standing, words.standing[note.standing].replace(/^[?\- ] /, "")],
  [words.names.from, localTime(note.valid_from)],
  ...(note.valid_to === null ? [] : [[words.names.to, localTime(note.valid_to)] as const]),
  [words.names.by, note.origin === "user" ? words.you : oneLine(note.origin, 100)],
];

/** The text of the note comes out of a file that anybody can have written, so the signs that nobody sees are taken out. */
export const noteText = (note: SeenNote, words: NoteWords, look: Look): string =>
  [
    look.strong(oneLine(note.title, 1_000)),
    facts(noteFacts(note, words), look.width),
    "",
    wrapped(visible(note.body).trimEnd(), look.width),
  ].join("\n");

export const hitsText = (
  hits: readonly NoteHit[],
  { words, asked, look }: { words: NoteWords; asked: string; look: Look },
): string =>
  hits.length === 0
    ? words.nothing(oneLine(asked, 200))
    : [
        ...hits.flatMap(({ note_id, title, passage, disagrees_with: others }) => [
          fit(`${note_id}  ${title}`, look.width),
          `    ${fit(passage, look.width - 4)}`,
          ...(others.length === 0
            ? []
            : [look.warn(`    ${fit(words.disagrees(others.join(", ")), look.width - 4)}`)]),
        ]),
        ...(hits.some((hit) => hit.disagrees_with.length > 0)
          ? [wrapped(words.settle, look.width)]
          : []),
      ].join("\n");
