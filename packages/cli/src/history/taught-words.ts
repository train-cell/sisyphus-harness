/** What `learn` and `skills` say about a skill that the distillation has found (plan §9.4), in both languages. */
import type { Language } from "./language.ts";

const EN = {
  waiting: (count: number) =>
    count === 1
      ? "1 skill that a strong model has taught is not in this project:"
      : `${count} skills that a strong model has taught are not in this project:`,
  taken: (where: string) => `Another skill has its name here: ${where}`,
  taughtBy: (teacher: string, run: string) => `Taught by ${teacher}, from the run ${run}.`,
  tried: (student: string, withIt: string, without: string) =>
    `${student} did the examples in ${withIt} runs with it, and in ${without} without it.`,
  of: (solved: number, runs: number) => `${solved} of ${runs}`,
  aScript: "That student was a script and no model, so this says nothing about any model.",
  outside: (kinds: string) =>
    `Words of others came into that run (${kinds}). Look at the steps with that in mind.`,
  like: (skills: string) =>
    `It says nearly the same as ${skills}. That one could be changed instead.`,
  noGate: "No gate has judged it. It counts because you say so.",
  text: "This is its whole text, letter by letter:",
  goesTo: (where: string) => `With your yes it goes to ${where}, with its origin beside it.`,
  ask: "Take it into this project?",
  unchanged: "Nothing was changed, and it still waits. To hear no more of it:",
  atTerminal: "A yes to a skill is said at a terminal, where you see its text.",
  isIn: (name: string) => `${name} is a skill of this project from the next task on.`,
  toGoBack: "To take it out again:",
  isHere: (where: string) => `It is in this project already: ${where}`,
  unknown: (typed: string) => `No skill with these two words waits for your yes: ${typed}`,
  isOut: (name: string) => `${name} is out of this project. It is kept, and waits as before:`,
  noMore: "To hear no more of it:",
  isAway: (name: string) => `${name} is put away and waits no more. To bring it back:`,
  isBack: (name: string) => `${name} waits for your yes again:`,
  isYours: (where: string) =>
    `You have changed ${where} since your yes, so it is yours. Take the folder away yourself`,
};

export type TaughtWords = typeof EN;

const EL: TaughtWords = {
  waiting: (count) =>
    count === 1
      ? "1 skill που δίδαξε ένα δυνατό μοντέλο δεν είναι σε αυτό το έργο:"
      : `${count} skills που δίδαξε ένα δυνατό μοντέλο δεν είναι σε αυτό το έργο:`,
  taken: (where) => `Εδώ έχει το όνομά του ένα άλλο skill: ${where}`,
  taughtBy: (teacher, run) => `Το δίδαξε το ${teacher}, από την εκτέλεση ${run}.`,
  tried: (student, withIt, without) =>
    `Το ${student} έλυσε τα παραδείγματα σε ${withIt} δοκιμές με αυτό και σε ${without} χωρίς.`,
  of: (solved, runs) => `${solved} από ${runs}`,
  aScript: "Ο μαθητής ήταν script και όχι μοντέλο, άρα αυτό δεν λέει τίποτα για κάποιο μοντέλο.",
  outside: (kinds) =>
    `Σε εκείνη την εκτέλεση μπήκαν λόγια άλλων (${kinds}). Δες τα βήματα με αυτό στον νου.`,
  like: (skills) => `Λέει σχεδόν τα ίδια με: ${skills}. Θα μπορούσε να αλλάξει εκείνο.`,
  noGate: "Καμία πύλη δεν το έκρινε. Ισχύει επειδή το λες εσύ.",
  text: "Αυτό είναι όλο το κείμενό του, γράμμα προς γράμμα:",
  goesTo: (where) => `Με το ναι σου πάει στο ${where}, με την προέλευσή του δίπλα.`,
  ask: "Να μπει σε αυτό το έργο;",
  unchanged: "Δεν άλλαξε τίποτα, και περιμένει ακόμη. Για να μην το ξανακούσεις:",
  atTerminal: "Το ναι για ένα skill λέγεται σε τερματικό, όπου βλέπεις το κείμενό του.",
  isIn: (name) => `Το ${name} είναι skill αυτού του έργου από την επόμενη εργασία.`,
  toGoBack: "Για να βγει πάλι:",
  isHere: (where) => `Είναι ήδη σε αυτό το έργο: ${where}`,
  unknown: (typed) => `Κανένα skill με αυτές τις δύο λέξεις δεν περιμένει το ναι σου: ${typed}`,
  isOut: (name) => `Το ${name} βγήκε από αυτό το έργο. Φυλάγεται και περιμένει όπως πριν:`,
  noMore: "Για να μην το ξανακούσεις:",
  isAway: (name) => `Το ${name} μπήκε στην άκρη και δεν περιμένει πια. Για να γυρίσει:`,
  isBack: (name) => `Το ${name} περιμένει πάλι το ναι σου:`,
  isYours: (where) =>
    `Άλλαξες το ${where} μετά το ναι σου, άρα είναι δικό σου. Βγάλε τον φάκελο μόνος σου`,
};

export const taughtWords = (language: Language): TaughtWords => (language === "el" ? EL : EN);
