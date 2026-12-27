/** The words of `away`, in English and in Greek. Each line says the same thing in both. */
import type { MethodResults } from "@harness/protocol";
import type { Language } from "../history/language.ts";

export type Away = MethodResults["kernel.away_mode_status"];
export type Machine = MethodResults["kernel.resource_status"]["machine"];

export interface AwayWords {
  readonly on: (until: string) => string;
  readonly off: string;
  readonly since: string;
  readonly reason: string;
  readonly awake: string;
  readonly awakeYes: string;
  readonly awakeNo: string;
  readonly mayRun: string;
  readonly works: Readonly<Record<Away["may_run"][number], string>>;
  readonly nothing: string;
  readonly limits: string;
  readonly tokens: (most: number) => string;
  readonly dollars: (most: number) => string;
  readonly noLimit: string;
  readonly power: string;
  /** What the kernel reads: an unknown battery is said as unknown, and never as full. */
  readonly battery: (machine: Pick<Machine, "power" | "battery_percent">) => string;
  readonly ended: Readonly<Record<NonNullable<Away["ended"]>, string>>;
  /** Said with every `on`: what it does not change. */
  readonly noRight: string;
  readonly begins: (until: string) => string;
  /** Said with an `on` while no lasting program runs. */
  readonly noProgram: string;
  readonly isOff: string;
  readonly wasOff: string;
  readonly refused: (battery: string) => string;
  /** The message to the person when the battery has ended it while they are away. */
  readonly endedByBattery: (battery: string) => string;
}

const ENGLISH: AwayWords = {
  on: (until) => `away mode: on, until ${until}`,
  off: "away mode: off",
  since: "since",
  reason: "reason",
  awake: "the computer",
  awakeYes: "is kept awake",
  awakeNo:
    "is not kept awake: the program for that does not run here. When it falls asleep, the work waits",
  mayRun: "may begin meanwhile",
  works: { cron: "scheduled jobs", trials: "tests of its own changes" },
  nothing: "nothing new",
  limits: "limits of its own",
  tokens: (most) => `${most.toLocaleString("en-US")} tokens`,
  dollars: (most) => `$${most}`,
  noLimit: "none. Your other limits hold",
  power: "power",
  battery: ({ power, battery_percent }) => {
    if (power === "none") return "no battery in this computer";
    if (power === "unknown") return "unknown: the battery cannot be read";
    const charge = battery_percent === null ? "a charge that is not known" : `${battery_percent} %`;
    return power === "mains" ? `plugged in, the battery has ${charge}` : `on battery, ${charge}`;
  },
  ended: {
    time: "it ended because its time was over",
    battery:
      "it ended because the battery fell below 20 %, or could not be read. More charge does not bring it back: away on",
    person: "you ended it",
  },
  noRight:
    "It gives no right to anything: what needs your yes waits for you, and your budgets and quiet hours hold.",
  begins: (until) => `✓ away mode is on until ${until}`,
  noProgram:
    "! the lasting program does not run: no job begins by itself, and away mode ends with the kernel, half an hour after its last use. Start it with: daemon start",
  isOff: "✓ away mode is off",
  wasOff: "away mode was off already",
  refused: (battery) =>
    `away mode needs 20 % of battery that can be read, and this computer says: ${battery}. Plug it in and try again`,
  endedByBattery: (battery) =>
    `Away mode ended by itself because of the battery (${battery}). The computer may sleep now, and the work waits.`,
};

const GREEK: AwayWords = {
  on: (until) => `λειτουργία απουσίας: ανοιχτή, έως ${until}`,
  off: "λειτουργία απουσίας: κλειστή",
  since: "από",
  reason: "λόγος",
  awake: "ο υπολογιστής",
  awakeYes: "μένει ξύπνιος",
  awakeNo:
    "δεν κρατιέται ξύπνιος: το πρόγραμμα γι' αυτό δεν τρέχει εδώ. Αν κοιμηθεί, η δουλειά περιμένει",
  mayRun: "μπορούν να αρχίσουν στο μεταξύ",
  works: { cron: "προγραμματισμένες δουλειές", trials: "δοκιμές των δικών του αλλαγών" },
  nothing: "τίποτα καινούριο",
  limits: "δικά της όρια",
  tokens: (most) => `${most.toLocaleString("el-GR")} tokens`,
  dollars: (most) => `$${most}`,
  noLimit: "κανένα. Ισχύουν τα άλλα όριά σου",
  power: "ρεύμα",
  battery: ({ power, battery_percent }) => {
    if (power === "none") return "αυτός ο υπολογιστής δεν έχει μπαταρία";
    if (power === "unknown") return "άγνωστο: η μπαταρία δεν διαβάζεται";
    const charge = battery_percent === null ? "άγνωστη φόρτιση" : `${battery_percent} %`;
    return power === "mains" ? `στο ρεύμα, η μπαταρία έχει ${charge}` : `με μπαταρία, ${charge}`;
  },
  ended: {
    time: "τελείωσε γιατί πέρασε η ώρα της",
    battery:
      "τελείωσε γιατί η μπαταρία έπεσε κάτω από 20 %, ή δεν διαβαζόταν. Η φόρτιση δεν την ξανανοίγει: away on",
    person: "την έκλεισες εσύ",
  },
  noRight:
    "Δεν δίνει δικαίωμα σε τίποτα: ό,τι θέλει το ναι σου σε περιμένει, και τα όρια και οι ώρες ησυχίας ισχύουν.",
  begins: (until) => `✓ η λειτουργία απουσίας είναι ανοιχτή έως ${until}`,
  noProgram:
    "! το συνεχές πρόγραμμα δεν τρέχει: καμία δουλειά δεν αρχίζει μόνη της, και η λειτουργία απουσίας τελειώνει μαζί με τον πυρήνα, μισή ώρα μετά την τελευταία χρήση του. Ξεκίνα το με: daemon start",
  isOff: "✓ η λειτουργία απουσίας είναι κλειστή",
  wasOff: "η λειτουργία απουσίας ήταν ήδη κλειστή",
  refused: (battery) =>
    `η λειτουργία απουσίας θέλει 20 % μπαταρία που να διαβάζεται, και αυτός ο υπολογιστής λέει: ${battery}. Βάλ' τον στο ρεύμα και ξαναδοκίμασε`,
  endedByBattery: (battery) =>
    `Η λειτουργία απουσίας τελείωσε μόνη της λόγω μπαταρίας (${battery}). Ο υπολογιστής μπορεί τώρα να κοιμηθεί, και η δουλειά περιμένει.`,
};

export const awayWordsOf = (language: Language): AwayWords => (language === "el" ? GREEK : ENGLISH);
