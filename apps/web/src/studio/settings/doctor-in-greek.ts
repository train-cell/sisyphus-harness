/**
 * What the doctor says, in Greek: one entry for each of its sentences and each next step, with their values. The page shows the commands of a
 * next step below it, and a reason that is there only in the words of whoever found it.
 */
import type { CodeFileWhy, DoctorLacks, DoctorWords, NetworkWhy } from "@harness/bff/wire";
import { LEVELS_IN_GREEK } from "../learn/words.ts";

type Numbers = DoctorLacks["measured.old"]["at_once"];
type Level = Pick<DoctorLacks["ability.level"], "level" | "reason" | "held_by">;

const counted = (count: number, one: string, more: string): string =>
  `${count} ${count === 1 ? one : more}`;
const list = new Intl.ListFormat("el", { type: "conjunction" });

const atOnce = ({ runs, sandboxes, test_jobs, cron_jobs }: Numbers): string =>
  `Μαζί χωρούν ${list.format([
    counted(runs, "εκτέλεση", "εκτελέσεις"),
    counted(sandboxes, "εντολή", "εντολές"),
    counted(test_jobs, "δοκιμή ή build", "δοκιμές ή builds"),
    counted(cron_jobs, "προγραμματισμένη δουλειά", "προγραμματισμένες δουλειές"),
  ])}.`;
const measured = (days: number): string =>
  days === 0 ? "Μετρήθηκε σήμερα." : `Μετρήθηκε πριν από ${counted(days, "μέρα", "μέρες")}.`;
const careful = (why: string) => (values: { readonly at_once: Numbers | null }) =>
  `${why}, οπότε ισχύουν προσεκτικά νούμερα.${values.at_once === null ? "" : ` ${atOnce(values.at_once)}`}`;
const MEASURE_AGAIN = "Μέτρησέ τον ξανά με αυτή την εντολή.";

const late = ({ seconds }: { readonly seconds: number }): string =>
  `Δεν απάντησε σε ${seconds} δευτερόλεπτα.`;
const LOOK_AGAIN = "Ξαναδοκίμασε όταν ο υπολογιστής έχει λιγότερη δουλειά.";

/** A folder of the app, or the app folder itself. */
const placeOf = ({ part, place }: { readonly part: string; readonly place: string }): string =>
  part === "" ? `Το ${place}` : `Το ${part} μέσα στο ${place}`;
const alsoOthers = (others: number): string =>
  others === 0 ? "" : ` Έχουν κάτι και ${counted(others, "ακόμη κομμάτι", "ακόμη κομμάτια")}.`;

const known = (values: { readonly models: number; readonly providers: number }): string =>
  `Γνωστά: ${counted(values.models, "μοντέλο", "μοντέλα")} από ${counted(values.providers, "πάροχο", "παρόχους")}`;

function level({ level, reason, held_by }: Level): string {
  const what = `Επίπεδο ${LEVELS_IN_GREEK.allows[level] ?? level}.`;
  if (reason !== "measured") return `${what} ${LEVELS_IN_GREEK.reasons[reason] ?? reason}`;
  const names = held_by.map((name) => LEVELS_IN_GREEK.families[name] ?? name);
  return names.length === 0
    ? what
    : `${what} Για το επόμενο πρέπει να περάσει: ${list.format(names)}.`;
}

/** Why the file with the switches does not count (`crates/harness-guards/src/file.rs`). */
const FAULTS: Readonly<Record<string, string>> = {
  link: "το αρχείο με τους διακόπτες, ή ο φάκελός του, είναι σύνδεσμος",
  not_a_file: "στη θέση του αρχείου με τους διακόπτες υπάρχει κάτι άλλο",
  foreign_owner: "το αρχείο με τους διακόπτες είναι άλλου χρήστη",
  writable_by_others: "το αρχείο με τους διακόπτες το αλλάζουν και άλλοι",
  unreadable: "το αρχείο με τους διακόπτες δεν διαβάζεται",
  too_long: "το αρχείο με τους διακόπτες είναι πολύ μεγάλο",
  not_json: "το αρχείο με τους διακόπτες δεν είναι JSON",
  wrong_shape: "το αρχείο με τους διακόπτες δεν λέει αυτό που πρέπει",
};

const WHOSE = {
  app_folder: "ο φάκελος της εφαρμογής",
  config_folder: "ο φάκελός του, το config",
  file: "το αρχείο",
};
/** What a word of `config/code.json` has to be (`packages/cli/src/work/code-file.ts`). */
const CODE_WORDS: Readonly<Record<string, string>> = {
  trusted: "μια λίστα με φακέλους",
  servers: "μια λίστα με διακομιστές",
  language: "το όνομα μιας γλώσσας",
  argv: "μια λίστα με τις λέξεις της εντολής του",
  tools: "μια λίστα με φακέλους",
  environment: "ονόματα, το καθένα με ένα κείμενο",
  idle_seconds: "ένας ακέραιος αριθμός δευτερολέπτων",
};
const ofServer = (server: number | null): string =>
  server === null ? "" : ` του διακομιστή ${server}`;
function codeFileWhy(why: CodeFileWhy): string {
  switch (why.kind) {
    case "config_link":
      return "ο φάκελός του, το config, είναι σύνδεσμος";
    case "link":
      return "είναι σύνδεσμος";
    case "folder":
      return "είναι φάκελος";
    case "no_file":
      return "δεν είναι αρχείο";
    case "closed":
      return "το πρόγραμμα δεν μπορεί να το διαβάσει";
    case "no_utf8":
      return "δεν είναι γραμμένο σε UTF-8";
    case "no_json":
      return "δεν είναι JSON, ή έχει ένα όνομα δύο φορές";
    case "foreign":
      return `${WHOSE[why.whose]} είναι άλλου χρήστη`;
    case "others_change":
      return `${WHOSE[why.whose]} αλλάζει και από άλλους`;
    case "too_long":
      return `είναι πολύ μεγάλο: μετράνε το πολύ ${why.kib} KiB`;
    case "no_object":
      return `το κείμενο${ofServer(why.server)} δεν είναι αντικείμενο JSON`;
    case "unknown_word":
      return `έχει μια λέξη${ofServer(why.server)} που δεν την ξέρει κανείς: "${why.word}"`;
    case "wrong_word":
      return `το "${why.word}"${ofServer(why.server)} πρέπει να είναι ${CODE_WORDS[why.word] ?? "αλλιώς"}`;
  }
}

/** Why `config/network.json` does not count (`packages/cli/src/work/company.ts`). */
const NETWORK_WHYS: Readonly<Record<Exclude<NetworkWhy["kind"], "unknown_word">, string>> = {
  names: 'το "names" είναι "proxy", ή δεν υπάρχει',
  user_and_key: 'το "user" και το "password_key" πάνε μαζί, και μαζί με έναν proxy',
  user: 'το "user" είναι ένα όνομα χωρίς άνω και κάτω τελεία',
  key_name:
    'το "password_key" είναι το ΟΝΟΜΑ ενός αποθηκευμένου κλειδιού, και ποτέ το ίδιο το κλειδί',
  proxy: 'το "proxy" είναι http://HOST:PORT, χωρίς χρήστη, κωδικό ή διαδρομή',
  certificates: 'το "certificates" είναι το όνομα ενός αρχείου με πιστοποιητικά (PEM)',
  certificates_missing: "το αρχείο με τα πιστοποιητικά δεν υπάρχει",
  certificates_others_change: "το αρχείο με τα πιστοποιητικά αλλάζει και από άλλους",
  certificates_too_large: "το αρχείο με τα πιστοποιητικά είναι πολύ μεγάλο",
  certificates_none: "το αρχείο με τα πιστοποιητικά δεν έχει κανένα (PEM)",
};
const networkWhy = (why: NetworkWhy): string =>
  why.kind === "unknown_word"
    ? `έχει "${why.word}", που δεν το ξέρει κανείς`
    : NETWORK_WHYS[why.kind];

const certificates = (counts: boolean): string =>
  counts ? " Μετράνε και τα πιστοποιητικά του." : "";
const isOn = (value: boolean): string => (value ? "ναι" : "όχι");

export const DOCTOR_IN_GREEK: DoctorWords = {
  "node.ok": ({ version }) => `Η έκδοση ${version} είναι αρκετά νέα.`,
  "node.too_old": ({ version }) => `Η έκδοση ${version} είναι πολύ παλιά.`,
  "node.too_old.next": "Εγκατάστησε το Node.js 26 ή νεότερο.",
  "git.ok": ({ version }) => `Είναι εγκατεστημένο: έκδοση ${version}.`,
  "git.missing": "Δεν είναι εγκατεστημένο.",
  "git.missing.next": "Εγκατάστησε το Git: οι εκτελέσεις δουλεύουν σε αντίγραφο του κλάδου σου.",
  "git.late": late,
  "git.late.next": LOOK_AGAIN,
  "kernel.not_built": "Δεν έχει χτιστεί.",
  "kernel.not_built.next": "Χτίσε τον με αυτή την εντολή, μέσα στον φάκελο του κώδικα.",
  "kernel.not_start": ({ place }) => `Το ${place} δεν ξεκινά.`,
  "kernel.not_start.next": "Χτίσε ή εγκατάστησέ τον ξανά.",
  "kernel.late": late,
  "kernel.late.next": LOOK_AGAIN,
  "kernel.older": ({ version }) =>
    `Απαντά ένας παλιότερος πυρήνας (${version}), από πριν ανανεωθεί το πρόγραμμα.`,
  "kernel.older.next":
    "Κλείσε κάθε παράθυρο και τερματικό που δουλεύει μαζί του, και με αυτή την εντολή το μόνιμο πρόγραμμα. Κλείνει μόνος του μετά από μισή ώρα, και η επόμενη εντολή ξεκινά τον νέο.",
  "kernel.first_run": ({ version }) => `${version}. Θα ξεκινήσει με την πρώτη εκτέλεση.`,
  "kernel.answers": ({ version, protocol, own }) =>
    `Απαντά η έκδοση ${version}, με πρωτόκολλο ${protocol} (αυτό το πρόγραμμα: ${own}).`,
  "sandbox.none": ({ system }) => `Δεν υπάρχει για το ${system}.`,
  "sandbox.none.next": "Εδώ οι εντολές μιας εκτέλεσης δεν γίνονται δεκτές.",
  "sandbox.not_working": ({ program }) => `Το ${program} δεν δουλεύει.`,
  "sandbox.not_working.next": ({ system }) =>
    system === "linux"
      ? "Εγκατάστησε το bubblewrap, και άφησέ το να φτιάχνει user namespaces. Χωρίς αυτό, οι εντολές μιας εκτέλεσης δεν γίνονται δεκτές."
      : "Χωρίς αυτό, οι εντολές μιας εκτέλεσης δεν γίνονται δεκτές.",
  "sandbox.late": late,
  "sandbox.late.next": LOOK_AGAIN,
  "sandbox.works": ({ program }) =>
    `Το ${program} δουλεύει: οι εντολές μιας εκτέλεσης δεν έχουν δίκτυο και γράφουν μόνο μέσα στο έργο.`,
  "programs.ok": "Οι εντολές μιας εκτέλεσης βρίσκουν τα ίδια προγράμματα με αυτό το τερματικό.",
  "programs.hidden": ({ programs }) =>
    `Οι εντολές μιας εκτέλεσης δεν βρίσκουν προγράμματα που βρίσκει αυτό το τερματικό: ${programs.join(", ")}.`,
  "programs.hidden.next": "Άνοιξέ τα με αυτή την εντολή.",
  "home.first_run": ({ place }) => `Το ${place} θα φτιαχτεί με την πρώτη εκτέλεση.`,
  "home.not_folder": ({ place }) => `Το ${place} δεν είναι φάκελος.`,
  "home.not_folder.next": "Πήγαινε εκείνο το αρχείο αλλού.",
  "home.open_to_others": ({ place }) =>
    `Το ${place} μπορούν να το δουν κι άλλοι χρήστες αυτού του υπολογιστή.`,
  "home.open_to_others.next": "Κλείσε το για τους άλλους με αυτή την εντολή.",
  "home.closed": (closed) =>
    `${placeOf(closed)} είναι κλειστό για το πρόγραμμα, οπότε δεν κρατά τίποτα νέο.`,
  "home.closed.next": "Άνοιξέ το με αυτή την εντολή.",
  "home.above_closed": ({ place, above }) =>
    `Το ${place} δεν υπάρχει ακόμη, και το πρόγραμμα δεν μπορεί να το φτιάξει: το ${above} είναι κλειστό.`,
  "home.above_closed.next": "Άνοιξε εκείνον τον φάκελο με αυτή την εντολή.",
  "home.no_place": ({ place, above }) =>
    `Το ${place} δεν υπάρχει ακόμη, και το πρόγραμμα δεν μπορεί να το φτιάξει εκεί: το ${above} δεν είναι δικό σου ή μόνο διαβάζεται.`,
  "home.no_place.next": "Δώσε έναν δικό σου φάκελο με το APP_HOME.",
  "home.only_reads": (closed) =>
    `${placeOf(closed)} είναι σε δίσκο που μόνο διαβάζεται, οπότε δεν κρατά τίποτα νέο.`,
  "home.only_reads.next": "Κάνε τον δίσκο να γράφεται ξανά.",
  "home.private": ({ place }) => `Το ${place} είναι μόνο για σένα.`,
  "space.ok": ({ gb }) => `${gb} GB. Φτάνει.`,
  "space.low": ({ gb }) => `${gb} GB. Είναι λίγος.`,
  "space.low.next": "Κάνε χώρο: το ledger και τα αντίγραφα των έργων θέλουν μερικά GB.",
  "measured.none": careful("Δεν έχει μετρηθεί"),
  "measured.none.next": "Μέτρησέ τον με αυτή την εντολή. Θέλει λιγότερο από ένα λεπτό.",
  "measured.damaged": careful("Η μέτρηση έχει χαλάσει"),
  "measured.damaged.next": MEASURE_AGAIN,
  "measured.old_system": careful("Μετρήθηκε πριν αλλάξει έκδοση το σύστημα"),
  "measured.old_system.next": MEASURE_AGAIN,
  "measured.other_computer": careful("Η μέτρηση έγινε σε άλλον υπολογιστή"),
  "measured.other_computer.next": MEASURE_AGAIN,
  "measured.clock": ({ at_once }) =>
    `${atOnce(at_once)} Η μέτρηση έχει ημερομηνία στο μέλλον, γιατί άλλαξε το ρολόι.`,
  "measured.clock.next": MEASURE_AGAIN,
  "measured.old": ({ at_once, days }) =>
    `${atOnce(at_once)} ${measured(days)} Είναι παλιά μέτρηση.`,
  "measured.old.next": MEASURE_AGAIN,
  "measured.ok": ({ at_once, days }) => `${atOnce(at_once)} ${measured(days)}`,
  "switches.off_first": "Κλειστή, ώσπου να την ανοίξεις.",
  "switches.fault": ({ fault }) =>
    `Όλα είναι κλειστά, γιατί ${FAULTS[fault] ?? `το αρχείο με τους διακόπτες έχει χαλάσει (${fault})`}.`,
  "switches.fault.next": "Διόρθωσε ή σβήσε το config/killswitch.json.",
  "switches.on_off": ({ changes, parts }) =>
    `Αλλαγές του εαυτού του: ${isOn(changes)}. Νέα κομμάτια: ${isOn(parts)}.`,
  "own_parts.none": "Τίποτα δεν έχει αλλάξει ακόμη.",
  "own_parts.in_order": "Είναι σε τάξη.",
  "own_parts.missing": ({ part, others }) =>
    `Το ${part} είναι σε χρήση, αλλά τα αρχεία του στην αποθήκη έχουν χαθεί, οπότε οι εργασίες συνεχίζουν χωρίς αυτό.${alsoOthers(others)}`,
  "own_parts.missing.next":
    "Βάλε πίσω τον φάκελό του από δικό σου αντίγραφο, ή αναίρεσε την αλλαγή με αυτή την εντολή.",
  "own_parts.kept": ({ part, others }) =>
    `Το ${part} είναι σε χρήση, αλλά τα αρχεία του έχουν χαθεί. Η αποθήκη έχει κρατήσει αντίγραφο.${alsoOthers(others)}`,
  "own_parts.kept.next": "Φέρε τα πίσω με αυτή την εντολή.",
  "own_parts.trouble": ({ part, others }) =>
    `${part === null ? "Κάτι" : `Το ${part}`} έχει πρόβλημα.${alsoOthers(others)}`,
  "own_parts.trouble.next":
    "Η πρώτη εντολή δείχνει τις αλλαγές, και η δεύτερη πώς στέκεται μία από αυτές.",
  "code.wrong": ({ why }) =>
    `Το config/code.json δεν μετράει: ${codeFileWhy(why)}. Κανένας διακομιστής γλώσσας δεν κοιτά τις αλλαγές.`,
  "code.wrong.next": "Διόρθωσε αυτό το αρχείο στον φάκελο της εφαρμογής, ή βγάλ' το.",
  "code.folder": ({ why }) =>
    `Το config/code.json δεν μετράει: ${codeFileWhy(why)}. Κανένας διακομιστής γλώσσας δεν κοιτά τις αλλαγές.`,
  "code.folder.next":
    "Βάλε εκεί έναν δικό σου φάκελο που δεν τον αλλάζει κανείς άλλος (chmod go-w).",
  "servers.npx": ({ servers }) =>
    `Το npx κοιτά πρώτα μέσα στο έργο, άρα αρχεία ενός έργου μπορούν να ορίσουν ποιο πρόγραμμα ξεκινά: ${servers.join(", ")}.`,
  "servers.npx.next": ({ programs, option }) =>
    `Γράψε ${option} αμέσως μετά το ${programs.join(" ή το ")} στο config/mcp.json, εκτός αν ο διακομιστής χρειάζεται πακέτο ή αποθετήριο πακέτων του έργου.`,
  "network.wrong": ({ why }) =>
    `Το config/network.json δεν διαβάζεται${why === null ? "" : `: ${networkWhy(why)}`}. Ως τότε δεν ρωτιέται κανένας πάροχος αλλού, καμία σελίδα, καμία αναζήτηση και κανένας διακομιστής εργαλείων αλλού.`,
  "network.wrong.next": "Διόρθωσε το config/network.json στον φάκελο της εφαρμογής, ή βγάλ' το.",
  "network.proxy": ({ proxy, has_certificates, takes_names }) =>
    `Πάροχοι, σελίδες, αναζητήσεις, το ραντάρ και οι διακομιστές εργαλείων με διεύθυνση περνούν από τον διαμεσολαβητή (proxy) σου ${proxy}.${certificates(has_certificates)}${
      takes_names
        ? " Μια σελίδα που το όνομά της δεν είναι γνωστό εδώ αναζητείται εκεί, οπότε εδώ δεν κρίνει κανείς τη διεύθυνσή της."
        : ""
    }`,
  "network.password": ({ proxy, has_certificates }) =>
    `Οι ερωτήσεις προς παρόχους περνούν από τον διαμεσολαβητή (proxy) σου ${proxy} με τον κωδικό του.${certificates(has_certificates)} Σελίδες, αναζητήσεις, το ραντάρ και οι διακομιστές εργαλείων χωρίς σύνδεση όχι, γιατί τον κωδικό τον έχει μόνο ο πυρήνας.`,
  "network.key":
    "Ο διαμεσολαβητής (proxy) σου θέλει κωδικό, και το κλειδί που ονομάζει το password_key δεν είναι αποθηκευμένο. Ως τότε κανένας πάροχος αλλού δεν ρωτιέται.",
  "network.key.next": "Αποθήκευσε το κλειδί με αυτή την εντολή, με το ίδιο όνομα.",
  "network.environment": ({ variables }) =>
    `Το περιβάλλον έχει ${variables.join(", ")}, και δεν χρησιμοποιείται.`,
  "network.environment.next":
    'Αν χρειάζεσαι διαμεσολαβητή (proxy), γράψε {"proxy": "http://HOST:PORT"} στο config/network.json του φακέλου της εφαρμογής.',
  "network.certificates": "Τα πιστοποιητικά της εταιρείας σου μετράνε μαζί με τα άλλα.",
  "models.chosen": (values) => `Δουλεύει το ${values.model}. ${known(values)}.`,
  "models.none_chosen": (values) => `${known(values)}. Δεν έχεις διαλέξει ποιο θα δουλεύει.`,
  "models.none_chosen.next": "Διάλεξε ένα με αυτή την εντολή.",
  "models.none": "Δεν έχει ρυθμιστεί κανένα.",
  "models.none.next": "Αυτή η δοκιμή δεν χρειάζεται μοντέλο.",
  "models.no_server":
    "Δεν έχει ρυθμιστεί κανένα, και κανένας διακομιστής μοντέλων δεν απαντά σε αυτόν τον υπολογιστή.",
  "models.no_server.next":
    "Ξεκίνα το Ollama, το LM Studio, το llama.cpp ή άλλον διακομιστή, και μετά γράψε την πρώτη εντολή. Η δεύτερη είναι μια δοκιμή που δεν χρειάζεται μοντέλο.",
  "models.server_answers": ({ servers }) =>
    `Δεν έχει ρυθμιστεί κανένα, αλλά απαντά διακομιστής μοντέλων: ${servers
      .map(
        ({ port, models, needs_key }) =>
          `θύρα ${port} (${needs_key ? "θέλει κλειδί" : counted(models, "μοντέλο", "μοντέλα")})`,
      )
      .join(", ")}.`,
  "models.server_answers.next": "Πρόσθεσέ τον με αυτή την εντολή.",
  "ability.no_model": "Δεν έχεις διαλέξει μοντέλο, οπότε κανένα δεν προτείνει αλλαγές.",
  "ability.not_looked": ({ commands }) =>
    `Δεν κοιτάχτηκε. Το λέει η εντολή ${commands.join(", ")}.`,
  "ability.unmeasured": "Καμία: κανείς δεν έχει μετρήσει το μοντέλο.",
  "ability.unmeasured.next": "Μέτρησέ το με αυτή την εντολή. Στέλνει πραγματικά αιτήματα.",
  "ability.measured": level,
  "ability.level": level,
  "ability.level.next": "Μέτρησέ το με αυτή την εντολή. Στέλνει πραγματικά αιτήματα.",
  "tokens.worth_it": ({ times }) =>
    `Τις τελευταίες 30 μέρες η απλή μέτρηση στάθηκε εμπόδιο ${counted(times, "φορά", "φορές")}, και η καλύτερη είναι κλειστή.`,
  "tokens.worth_it.next": "Δες με αυτή την εντολή τι έμαθε και αν αξίζει να την ανοίξεις.",
  "keys.none_needed": "Κανένας πάροχος δεν χρειάζεται κλειδί.",
  "keys.none_stored": "Δεν έχει αποθηκευτεί κανένα ακόμη.",
  "keys.none_stored.next": "Αποθήκευσε ένα με αυτή την εντολή.",
  "keys.stored": ({ keys }) =>
    keys === 1
      ? "Ο πυρήνας έχει το 1 που χρειάζεται."
      : `Ο πυρήνας έχει και τα ${keys} που χρειάζονται.`,
  "keys.missing": ({ keys }) =>
    `Λείπουν: ${keys.map(({ name, provider }) => `${name} (για το ${provider})`).join(", ")}.`,
  "keys.missing.next": "Αποθήκευσέ το με αυτή την εντολή.",
};
