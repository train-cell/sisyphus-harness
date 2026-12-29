/** What the harness answers when it does not take a schedule in words, and what it guessed when it does. */
import type { Language } from "../say.ts";
import type { PhraseReason } from "./errors.ts";

type Say = Record<Language, (what: string) => string>;

const REASONS: Record<PhraseReason, Say> = {
  no_time: {
    el: () =>
      "Δεν βρήκα πότε να γίνει. Γράψε για παράδειγμα «κάθε Δευτέρα στις 9» ή «σε 20 λεπτά».",
    en: () => 'I found no time in it. Write for example "every Monday at 9" or "in 20 minutes".',
  },
  too_long: {
    el: () => "Το κείμενο είναι πολύ μεγάλο. Γράψε την ώρα χωριστά από την εργασία.",
    en: () => "The text is too long. Write the time apart from the task.",
  },
  uneven: {
    el: (what) => what,
    en: (what) => what,
  },
  every_other: {
    el: (what) =>
      `«${what}»: ένα πρόγραμμα δεν μετράει μέρες ή εβδομάδες από μία εκτέλεση ως την άλλη. Διάλεξε σταθερές μέρες, για παράδειγμα «κάθε Δευτέρα και Πέμπτη στις 9».`,
    en: (what) =>
      `"${what}": a schedule does not count days or weeks from one run to the next. Choose fixed days, for example "every Monday and Thursday at 9".`,
  },
  nth_weekday: {
    el: (what) =>
      `«${what}» δεν γράφεται ως πρόγραμμα. Διάλεξε μια μέρα του μήνα, για παράδειγμα «την 1η κάθε μήνα στις 9».`,
    en: (what) =>
      `"${what}" cannot be written as a schedule. Choose a day of the month, for example "on the 1st of every month at 9".`,
  },
  last_day: {
    el: (what) =>
      `«${what}» δεν γράφεται ως πρόγραμμα, γιατί οι μήνες δεν έχουν ίσες μέρες. Διάλεξε για παράδειγμα «την 1η κάθε μήνα» ή «στις 28 κάθε μήνα».`,
    en: (what) =>
      `"${what}" cannot be written as a schedule, because months differ in length. Choose for example "on the 1st of every month" or "on the 28th of every month".`,
  },
  exception: {
    el: (what) =>
      `Δεν κρατάω εξαιρέσεις («${what}»). Γράψε τις μέρες που θέλεις, για παράδειγμα «Δευτέρα έως Σάββατο στις 9».`,
    en: (what) =>
      `I keep no exceptions ("${what}"). Name the days that you want, for example "Monday to Saturday at 9".`,
  },
  until: {
    el: (what) =>
      `Ένα πρόγραμμα δεν έχει τέλος («${what}»). Γράψε το χωρίς αυτό και σταμάτησέ το με παύση.`,
    en: (what) => `A schedule has no end ("${what}"). Write it without that, and pause it later.`,
  },
  week_day: {
    el: () => "Ποια μέρα της εβδομάδας; Γράψε για παράδειγμα «κάθε Δευτέρα στις 9».",
    en: () => 'Which day of the week? Write for example "every Monday at 9".',
  },
  month_day: {
    el: () => "Ποια μέρα του μήνα; Γράψε για παράδειγμα «την 1η κάθε μήνα στις 9».",
    en: () => 'Which day of the month? Write for example "on the 1st of every month at 9".',
  },
  which_day: {
    el: (what) => `«${what}»: ποια μέρα; Γράψε «το Σάββατο στις 9» ή «κάθε Σαββατοκύριακο στις 9».`,
    en: (what) => `"${what}": which day? Write "on Saturday at 9" or "every weekend at 9".`,
  },
  two_times: {
    el: () => "Αυτές οι ώρες δεν χωράνε σε ένα πρόγραμμα. Φτιάξε μία εργασία για κάθε ώρα.",
    en: () => "These times do not fit into one schedule. Make one job for each time.",
  },
  two_schedules: {
    el: (what) => `Βρήκα κι άλλη ώρα: «${what}». Φτιάξε μία εργασία για κάθε πρόγραμμα.`,
    en: (what) => `I found another time: "${what}". Make one job for each schedule.`,
  },
  time: {
    el: (what) => `«${what}» δεν είναι ώρα. Γράψε από 00:00 έως 23:59.`,
    en: (what) => `"${what}" is not a time. Write 00:00 to 23:59.`,
  },
  date: {
    el: (what) => `«${what}» δεν υπάρχει στο ημερολόγιο.`,
    en: (what) => `"${what}" is not in the calendar.`,
  },
  date_order: {
    el: (what) => `«${what}» διαβάζεται με δύο τρόπους. Γράψε τον μήνα με γράμματα.`,
    en: (what) => `"${what}" can be read in two ways. Write the name of the month.`,
  },
  past: {
    el: (what) => `Αυτή η ώρα έχει περάσει (${what}).`,
    en: (what) => `That time has passed (${what}).`,
  },
  window: {
    el: (what) =>
      `«${what}»: γράψε ολόκληρες ώρες της ίδιας μέρας, για παράδειγμα «από τις 9 μέχρι τις 17».`,
    en: (what) => `"${what}": write full hours of one day, for example "from 9 to 17".`,
  },
  either: {
    el: (what) => `«${what}»: ποιο από τα δύο; Γράψε ένα, ή «και» όταν θέλεις και τα δύο.`,
    en: (what) => `"${what}": which of the two? Write one, or "and" when you want both.`,
  },
  negated: {
    el: (what) =>
      `Δεν κρατάω αρνήσεις («${what}»). Γράψε πότε θέλεις να γίνει, για παράδειγμα «Δευτέρα έως Παρασκευή στις 9».`,
    en: (what) =>
      `I keep no "not" ("${what}"). Write when it should happen, for example "Monday to Friday at 9".`,
  },
  zone: {
    el: (what) =>
      `«${what}»: διαβάζω τις ώρες στη ζώνη της εργασίας. Γράψε την ώρα όπως είναι εκεί, ή διάλεξε άλλη ζώνη για την εργασία.`,
    en: (what) =>
      `"${what}": I read hours in the zone of the job. Write the hour as it is there, or choose another zone for the job.`,
  },
  event_name: {
    el: (what) =>
      `«${what}»: το όνομα ενός συμβάντος έχει μικρά λατινικά γράμματα, ψηφία και _, για παράδειγμα «όταν συμβεί calendar_changed».`,
    en: (what) =>
      `"${what}": the name of an event has small letters, digits and _, for example "when calendar_changed happens".`,
  },
  unread: {
    el: (what) =>
      `Δεν καταλαβαίνω το «${what}». Γράψε μόνο πότε να γίνει, για παράδειγμα «κάθε Δευτέρα στις 9».`,
    en: (what) =>
      `I do not understand "${what}". Write only when it should happen, for example "every Monday at 9".`,
  },
};

export const explain = (reason: PhraseReason, language: Language, what: string): string =>
  REASONS[reason][language](what);

/** "Every 45 minutes" has no place in a schedule. The nearest steps that have one. */
export function explainUneven(
  what: string,
  unit: "minutes" | "hours",
  nearest: readonly number[],
  language: Language,
): string {
  if (language === "el") {
    const [inside, units] = unit === "minutes" ? ["μία ώρα", "λεπτά"] : ["μία μέρα", "ώρες"];
    return `«${what}» δεν μοιράζεται ακριβώς μέσα σε ${inside}. Διάλεξε ${nearest.join(" ή ")} ${units}.`;
  }
  const inside = unit === "minutes" ? "an hour" : "a day";
  return `"${what}" does not divide ${inside} evenly. Choose ${nearest.join(" or ")} ${unit}.`;
}

/** Something that the harness added or left out when it read the words. The person sees it before anything is saved. */
export type Note =
  | { readonly kind: "time_assumed"; readonly time: string }
  | { readonly kind: "hour_unclear"; readonly time: string }
  | { readonly kind: "short_months"; readonly day: number }
  | { readonly kind: "leap_day" }
  | { readonly kind: "unread"; readonly text: string };

export function noteText(note: Note, language: Language): string {
  const isGreek = language === "el";
  switch (note.kind) {
    case "time_assumed":
      return isGreek
        ? `Δεν είπες ώρα, οπότε έβαλα ${note.time}.`
        : `You named no time, so I took ${note.time}.`;
    case "hour_unclear":
      return isGreek
        ? `Το διάβασα ως ${note.time}. Για το απόγευμα γράψε «το απόγευμα».`
        : `I read it as ${note.time}. For the afternoon write "pm".`;
    case "short_months":
      return isGreek
        ? `Οι μήνες χωρίς ${note.day}η μέρα παραλείπονται.`
        : `Months without a day ${note.day} are left out.`;
    case "leap_day":
      return isGreek
        ? "Η 29η Φεβρουαρίου έρχεται μόνο στα δίσεκτα έτη."
        : "The 29th of February comes only in leap years.";
    case "unread":
      return isGreek
        ? `Το «${note.text}» έμεινε στο κείμενο της εργασίας και δεν άλλαξε το πρόγραμμα.`
        : `"${note.text}" stayed in the text of the task and did not change the schedule.`;
  }
}
