/** What `grow` says around the program that does the work, in both languages (decision D40). The steps and the reasons come from there, in the same language. */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

const run = BRAND.command;

export interface Kit {
  readonly checks_passed: number;
  readonly checks_total: number;
  readonly negative_refused: number;
  readonly negative_total: number;
}

const EN = {
  twoWriters:
    "--writer FILE names a program of its own, so --model, --yes and --max-cost say nothing beside it",
  jobAlone:
    "--job goes alone: its words and its time are those of your own runs, and no model writes it. For a job in other words: cron task",
  stopped:
    "stopped. Nothing is in use, and nothing is lost: the same command goes on where it was. An answer that the model was still writing is asked for again, once",
  brokeOff: (why: string) => `the work broke off: ${why}`,
  yesAtTerminal: (model: string) =>
    `Nothing was sent to ${model}: it costs money or is not on this computer, and only the terminal takes a yes for that.`,
  ready: (change: string) => `✓ ${change}`,
  checked: ({ checks_passed, checks_total, negative_refused, negative_total }: Kit) =>
    `It has passed ${checks_passed} of ${checks_total} checks in the sandbox, and refused ${negative_refused} of ${negative_total} wrong inputs.`,
  waits:
    "It is NOT in use. It comes into use only when it has won a trial against the program as it is now, and you have said yes to it. The night begins that trial while the daemon runs, or you do.",
  switchesOff: (names: readonly string[]) =>
    `No trial begins and no conversation has the tool while ${names.join(" and ")} ${names.length === 1 ? "is" : "are"} off: ${names.map((name) => `${run} flags set ${name} on`).join(" and ")}.`,
  beginIt: (id: string) => `  begin now:    ${run} evolve prove ${id}`,
  tryIt: (folder: string) => `  try it:       ${run} plugin try ${folder} "goal"`,
  lookAtIt: (id: string) => `  look at it:   ${run} evolve show ${id}`,
  takeItBack: (id: string) => `  take it back: ${run} undo ${id}`,
  nothing: (why: string) => `Nothing was made: ${why}.`,
  command: (command: string) => `  ${run} ${command}`,
  notIt: (words: string) => `Not what you mean? This makes a new tool: ${run} grow --new ${words}`,
  learn: `  the skills that wait for your yes: ${run} learn`,
};

const EL: typeof EN = {
  twoWriters:
    "το --writer FILE δίνει δικό του πρόγραμμα, οπότε τα --model, --yes και --max-cost δεν λένε τίποτα δίπλα του",
  jobAlone:
    "το --job πάει μόνο του: τα λόγια και η ώρα είναι από τις δικές σου δουλειές, και δεν τη γράφει κανένα μοντέλο. Για δουλειά με άλλα λόγια: cron task",
  stopped:
    "σταμάτησε. Τίποτα δεν μπήκε σε χρήση και τίποτα δεν χάθηκε: η ίδια εντολή συνεχίζει από εκεί που έμεινε. Αν το μοντέλο έγραφε ακόμη, ρωτιέται άλλη μία φορά",
  brokeOff: (why) => `η δουλειά διακόπηκε: ${why}`,
  yesAtTerminal: (model) =>
    `Δεν στάλθηκε τίποτα στο ${model}: κοστίζει χρήματα ή δεν τρέχει σε αυτόν τον υπολογιστή, και το ναι για αυτό το παίρνει μόνο το τερματικό.`,
  ready: (change) => `✓ ${change}`,
  checked: ({ checks_passed, checks_total, negative_refused, negative_total }) =>
    `Πέρασε ${checks_passed} από τους ${checks_total} ελέγχους, κλεισμένο στο sandbox, και απέρριψε ${negative_refused} από τις ${negative_total} λάθος εισόδους.`,
  waits:
    "ΔΕΝ είναι σε χρήση. Για να μπει, πρέπει πρώτα να κερδίσει μια δοκιμή απέναντι στο πρόγραμμα όπως είναι σήμερα, και μετά να πεις ναι. Αυτή τη δοκιμή την ξεκινά η νύχτα, όσο δουλεύει ο daemon, ή την ξεκινάς εσύ.",
  switchesOff: (names) =>
    `Όσο ${names.length === 1 ? "είναι κλειστό το" : "είναι κλειστά τα"} ${names.join(" και ")}, δεν ξεκινά καμία δοκιμή και καμία συνομιλία δεν έχει το εργαλείο: ${names.map((name) => `${run} flags set ${name} on`).join(" και ")}.`,
  beginIt: (id) => `  ξεκίνα τώρα:  ${run} evolve prove ${id}`,
  tryIt: (folder) => `  δοκίμασέ το:  ${run} plugin try ${folder} "στόχος"`,
  lookAtIt: (id) => `  δες το:       ${run} evolve show ${id}`,
  takeItBack: (id) => `  πάρ' το πίσω: ${run} undo ${id}`,
  nothing: (why) => `Δεν φτιάχτηκε τίποτα: ${why}.`,
  command: (command) => `  ${run} ${command}`,
  notIt: (words) => `Δεν εννοείς αυτό; Έτσι φτιάχνεται νέο εργαλείο: ${run} grow --new ${words}`,
  learn: `  τα skills που περιμένουν το ναι σου: ${run} learn`,
};

export type GrowWords = typeof EN;

export function growWords(language: Language): GrowWords {
  return language === "el" ? EL : EN;
}
