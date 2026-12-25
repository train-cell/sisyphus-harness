/** What the learner says to a person, in both languages: a part of the table in `words.ts`, with the same rule of one line of 80 columns. */
import { BRAND } from "@harness/protocol";

const run = BRAND.command;

export const LEARN_EN = {
  on: "Learning is on.",
  off: `Learning is off. Turn it on with: ${run} learn on`,
  corrections: "a rule from what you correct in a conversation",
  experience: "a skill from a hard task that worked in the end",
  newParts: "the kernel lets new parts be made at all",
  alsoOpens: `The last switch also opens new parts for ${run} evolve, if that is on.`,
  staysOpen: `The kernel still lets ${run} evolve make new parts. To close that too:`,
  staysYours: `What you said yes to stays in use. ${run} undo takes it back.`,
  offNow: "Learning is off, so nothing is proposed. Turn it on with:",
  heard: "I take your correction as a lesson:",
  tries: "I try it in a copy of the project, once without it and once with it.",
  costs: (minutes: number, tokens: string, model: string) =>
    `That takes at most ${minutes} minutes and ${tokens} tokens of ${model}.`,
  price: (dollars: string) =>
    `It costs at most ${dollars} US dollars, at the price that you have set.`,
  noPrice: "What that costs is not known, because no price is set for this model.",
  isFree: "Your files stay as they are. Ctrl-C ends only this try.",
  leftOut: (count: number) =>
    count === 1
      ? "The copy is without 1 changed file, because it is in no commit."
      : `The copy is without ${count} changed files, because they are in no commit.`,
  stopped: "The try was stopped, and no rule was written.",
  tryLater: "To try it again later:",
  broke: "Learning broke off. Your task and the rules stay as they were.",
  brokeBefore: "What you took back since the last task could not be looked at.",
  forReport: (code: string) => `For a bug report: ${code}`,
  isAt: (where: string) => `It is here: ${where}`,
  newRule: "New rule:",
  changedRule: "Changed rule:",
  newSkill: "New skill:",
  changedSkill: "Changed skill:",
  insteadOf: "In place of:",
  ownSkill: (where: string) =>
    `A skill of yours speaks of it too, and I do not change it: ${where}`,
  sayYes: "See exactly what changes, and say yes or no:",
  skillFirst: "A skill is compared on other tasks before you are asked. To ask for that:",
  firstOn: "Learning is off now, and a yes counts only while it is on. First:",
  proposalsOff: "A skill from your work is only proposed while you let the harness propose:",
  handedOver: "It is handed over. Nothing is in use yet: a skill is compared on other tasks.",
  seeIt: "See how it stands with:",
  noProposal: "The proposal could not be made, and nothing has changed.",
  atTerminal: "A yes to a lesson is said at a terminal, where you see what changes.",
  newer: "This lesson has a newer text, which you have not read yet:",
  which: "Its two words stand below the proposal: /learn yes ARTIFACT DIGEST",
};

export type LearnWords = typeof LEARN_EN;

export const LEARN_EL: LearnWords = {
  on: "Η μάθηση είναι ανοιχτή.",
  off: `Η μάθηση είναι κλειστή. Άνοιξέ τη με: ${run} learn on`,
  corrections: "ένας κανόνας από ό,τι διορθώνεις σε μια συνομιλία",
  experience: "ένα skill από δύσκολη εργασία που πέτυχε στο τέλος",
  newParts: "ο πυρήνας επιτρέπει να φτιάχνονται νέα κομμάτια",
  alsoOpens: `Ο τελευταίος διακόπτης ανοίγει και τα νέα κομμάτια του ${run} evolve.`,
  staysOpen: `Ο πυρήνας αφήνει ακόμη το ${run} evolve να φτιάχνει κομμάτια. Κλείνει με:`,
  staysYours: `Όσα έχουν το ναι σου μένουν σε χρήση. Τα παίρνει πίσω το ${run} undo.`,
  offNow: "Η μάθηση είναι κλειστή, οπότε δεν προτείνεται τίποτα. Άνοιξέ τη με:",
  heard: "Κρατάω τη διόρθωσή σου ως μάθημα:",
  tries: "Το δοκιμάζω σε αντίγραφο του έργου, μία φορά χωρίς αυτό και μία με αυτό.",
  costs: (minutes, tokens, model) => `Ως ${minutes} λεπτά και ${tokens} tokens με το ${model}.`,
  price: (dollars) => `Κοστίζει το πολύ ${dollars} δολάρια, με την τιμή που έχεις ορίσει.`,
  noPrice: "Το κόστος δεν είναι γνωστό: δεν έχεις ορίσει τιμή για το μοντέλο.",
  isFree: "Τα αρχεία σου δεν αλλάζουν. Το Ctrl-C σταματά μόνο αυτή τη δοκιμή.",
  leftOut: (count) =>
    count === 1
      ? "Από το αντίγραφο λείπει 1 αλλαγμένο αρχείο: δεν είναι σε κανένα commit."
      : `Από το αντίγραφο λείπουν ${count} αλλαγμένα αρχεία: δεν είναι σε κανένα commit.`,
  stopped: "Η δοκιμή σταμάτησε και δεν γράφτηκε κανένας κανόνας.",
  tryLater: "Για να δοκιμαστεί ξανά αργότερα:",
  broke: "Η μάθηση διακόπηκε. Η εργασία σου και οι κανόνες μένουν όπως ήταν.",
  brokeBefore: "Δεν μπόρεσα να δω τι αναίρεσες μετά την προηγούμενη εργασία.",
  forReport: (code) => `Για αναφορά σφάλματος: ${code}`,
  isAt: (where) => `Είναι εδώ: ${where}`,
  newRule: "Νέος κανόνας:",
  changedRule: "Κανόνας που αλλάζει:",
  newSkill: "Νέο skill:",
  changedSkill: "Skill που αλλάζει:",
  insteadOf: "Στη θέση του:",
  ownSkill: (where) => `Το λέει και ένα δικό σου skill, και δεν το αλλάζω: ${where}`,
  sayYes: "Δες ακριβώς τι αλλάζει και πες ναι ή όχι:",
  skillFirst: "Ένα skill συγκρίνεται σε άλλες εργασίες πριν ερωτηθείς. Για να ζητηθεί:",
  firstOn: "Η μάθηση είναι τώρα κλειστή, και το ναι ισχύει μόνο όταν είναι ανοιχτή. Πρώτα:",
  proposalsOff: "Skill από την εργασία σου προτείνεται μόνο αν επιτρέπεις προτάσεις:",
  handedOver: "Παραδόθηκε. Δεν ισχύει τίποτα ακόμη: το skill συγκρίνεται σε άλλες εργασίες.",
  seeIt: "Δες πού βρίσκεται με:",
  noProposal: "Η πρόταση δεν έγινε, και δεν άλλαξε τίποτα.",
  atTerminal: "Το ναι για ένα μάθημα λέγεται σε τερματικό, όπου βλέπεις τι αλλάζει.",
  newer: "Το μάθημα αυτό έχει νεότερο κείμενο, που δεν το έχεις διαβάσει ακόμη:",
  which: "Οι δύο λέξεις του είναι κάτω από την πρόταση: /learn yes ARTIFACT DIGEST",
};
