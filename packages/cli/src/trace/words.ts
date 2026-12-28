/** Everything that `trace export` says, in both languages (decision D72). */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

/** Where the owner writes the address. */
export const FILE = "config/telemetry.json";

const EXAMPLE = `{"otlp": {"url": "http://127.0.0.1:4318/v1/traces"}}`;
const history = `${BRAND.command} history`;
const storeKey = `${BRAND.command} key set NAME`;
const many = (count: number, one: string, more: string) => `${count} ${count === 1 ? one : more}`;

const EN = {
  notSet: `No collector is set, so nothing can go anywhere. The address stands in ${FILE} of the app folder, for example ${EXAMPLE}`,
  noRun: (typed: string) =>
    `There is no run "${typed}", or more than one begins like that. ${history} shows them.`,
  nothing: "This run has no steps that could go. Nothing was sent.",
  staysHere:
    "This run was held to this computer, and the collector is on another one. Nothing was sent.",
  faults: {
    key_name: `"key" is the NAME of a stored key, and never the key itself. Store it with: ${storeKey}`,
    key_missing: `"key" names one that is not stored. Store it with: ${storeKey}`,
    key_of_a_program: `"key" names one that a program prints, and the key of a collector has to be stored: ${storeKey}`,
    key_header:
      '"header" is the name of one header for the key, in small letters such as x-api-key, and it stands beside "key"',
    address:
      "its address must be https with a plain host name, or http with 127.0.0.1 or [::1], with a path such as /v1/traces and no user name, key or question mark",
    link: "it or its folder is a link",
    not_a_file: "it is no file",
    foreign_owner: "it belongs to another user",
    writable_by_others: "others can write it (chmod 600)",
    unreadable: "it cannot be read",
    too_long: "it is too long",
    not_json: "it is no JSON, or has a name twice",
    wrong_shape: `it says something else than ${EXAMPLE}`,
  } as Readonly<Record<string, string>>,
  badFile: (why: string) => `${FILE} does not count: ${why}. Nothing was sent.`,
  run: "Run",
  to: "To",
  here: "this computer",
  elsewhere: "another computer",
  key: "Key",
  keyIn: (name: string, header: string) => `${name}, in the header ${header}`,
  steps: "Steps",
  inRequests: (steps: number, requests: number) =>
    `${steps}, in ${many(requests, "request", "requests")}, each with its kind, its times and a hash in the place of its ID`,
  goes: "Goes along",
  noAttributes: "nothing else",
  stays: "Stays here",
  left: (spans: number, attributes: number, events: number) =>
    `${many(spans, "step", "steps")}, ${many(attributes, "attribute", "attributes")}, ${many(events, "event", "events")}`,
  question: "Send this now, once?",
  notSent: "Nothing was sent.",
  noPerson:
    "Only a person at a terminal can send the steps of a run, after the question. Nothing was sent. --dry-run shows what would go.",
  changed: "What would go has changed since it was shown. Nothing was sent. Ask again to see it.",
  interrupted:
    "Stopped. The collector may have got a part of it. Nothing sends the rest by itself.",
  taken: (taken: number, host: string) => `Sent: ${host} took ${many(taken, "step", "steps")}.`,
  someRejected: (taken: number, rejected: number, host: string) =>
    `${host} took ${many(taken, "step", "steps")} and says that it did not take ${rejected}. Nothing sends them again by itself.`,
  refused: {
    address: () => "The address cannot be used.",
    key: () => "The key of the collector could not be read from the store of keys.",
    redirect: (host, status) =>
      `${host} answered ${status}: it sends us to another address. That was not followed. Write the right address into ${FILE}.`,
    status: (host, status) => `${host} did not take it: it answered ${status}.`,
    certificate: (host) => `The certificate or the encryption of ${host} is not in order.`,
    no_connection: (host) => `No connection to ${host}.`,
    proxy: (host) => `The proxy of config/network.json opens no way to ${host}.`,
    timed_out: () => "The time for the whole export was used up, and the rest was not sent.",
    stopped: () => "It was stopped, and the rest was not sent.",
  } as Readonly<Record<string, (host: string, status: number) => string>>,
  unknown: {
    timed_out: (host) => `${host} gave no whole answer in time.`,
    broke_off: (host) => `The connection to ${host} broke off before its answer was whole.`,
    too_long: (host) => `The answer of ${host} was too long and was not read to its end.`,
    not_otlp: (host) => `The answer of ${host} is not the one of a collector. Look at the address.`,
    gateway: (host, status) =>
      `${host} answered ${status}: something between it and the collector gave up.`,
    stopped: () => "It was stopped while it was sent.",
  } as Readonly<Record<string, (host: string, status: number) => string>>,
  maybe: "Nobody can say whether it was taken, and nothing sends it again by itself.",
  before: (taken: number, rejected: number) =>
    rejected === 0
      ? `${many(taken, "step", "steps")} had been taken before that.`
      : `Before that ${many(taken + rejected, "step", "steps")} had gone: taken ${taken}, not taken ${rejected}.`,
  lost: "The kernel ended or did not answer while it was sent.",
};

const EL: typeof EN = {
  notSet: `Δεν έχει οριστεί συλλέκτης, οπότε τίποτα δεν μπορεί να πάει πουθενά. Η διεύθυνση γράφεται στο ${FILE} του φακέλου της εφαρμογής, για παράδειγμα ${EXAMPLE}`,
  noRun: (typed) =>
    `Δεν υπάρχει εργασία «${typed}», ή αρχίζουν έτσι περισσότερες από μία. Τις δείχνει το ${history}.`,
  nothing: "Αυτή η εργασία δεν έχει βήματα που να μπορούν να φύγουν. Δεν στάλθηκε τίποτα.",
  staysHere:
    "Αυτή η εργασία κρατήθηκε σε αυτόν τον υπολογιστή και ο συλλέκτης είναι σε άλλον. Δεν στάλθηκε τίποτα.",
  faults: {
    key_name: `το "key" είναι το ΟΝΟΜΑ ενός αποθηκευμένου κλειδιού και ποτέ το ίδιο το κλειδί. Αποθηκεύεται με: ${storeKey}`,
    key_missing: `το "key" λέει ένα που δεν είναι αποθηκευμένο. Αποθηκεύεται με: ${storeKey}`,
    key_of_a_program: `το "key" λέει ένα που το τυπώνει πρόγραμμα, και το κλειδί ενός συλλέκτη πρέπει να είναι αποθηκευμένο: ${storeKey}`,
    key_header:
      'το "header" είναι το όνομα μιας κεφαλίδας για το κλειδί, με μικρά γράμματα όπως x-api-key, και στέκεται δίπλα στο "key"',
    address:
      "η διεύθυνση πρέπει να είναι https με απλό όνομα, ή http με 127.0.0.1 ή [::1], με διαδρομή όπως /v1/traces και χωρίς όνομα χρήστη, κλειδί ή ερωτηματικό",
    link: "αυτό ή ο φάκελός του είναι σύνδεσμος",
    not_a_file: "δεν είναι αρχείο",
    foreign_owner: "ανήκει σε άλλον χρήστη",
    writable_by_others: "μπορούν να το γράψουν και άλλοι (chmod 600)",
    unreadable: "δεν διαβάζεται",
    too_long: "είναι πολύ μεγάλο",
    not_json: "δεν είναι JSON, ή έχει ένα όνομα δύο φορές",
    wrong_shape: `λέει κάτι άλλο από ${EXAMPLE}`,
  },
  badFile: (why) => `Το ${FILE} δεν μετράει: ${why}. Δεν στάλθηκε τίποτα.`,
  run: "Εργασία",
  to: "Προς",
  here: "αυτός ο υπολογιστής",
  elsewhere: "άλλος υπολογιστής",
  key: "Κλειδί",
  keyIn: (name, header) => `${name}, στην κεφαλίδα ${header}`,
  steps: "Βήματα",
  inRequests: (steps, requests) =>
    `${steps}, σε ${many(requests, "αίτημα", "αιτήματα")}, το καθένα με το είδος του, τους χρόνους του και ένα αποτύπωμα στη θέση του ID του`,
  goes: "Πάνε μαζί",
  noAttributes: "τίποτα άλλο",
  stays: "Μένουν εδώ",
  left: (spans, attributes, events) =>
    `${many(spans, "βήμα", "βήματα")}, ${many(attributes, "στοιχείο", "στοιχεία")}, ${many(events, "συμβάν", "συμβάντα")}`,
  question: "Να σταλούν τώρα, μία φορά;",
  notSent: "Δεν στάλθηκε τίποτα.",
  noPerson:
    "Μόνο ένας άνθρωπος σε τερματικό μπορεί να στείλει τα βήματα μιας εργασίας, μετά την ερώτηση. Δεν στάλθηκε τίποτα. Το --dry-run δείχνει τι θα έφευγε.",
  changed:
    "Αυτό που θα έφευγε άλλαξε από τότε που φάνηκε. Δεν στάλθηκε τίποτα. Ζήτησέ το ξανά για να το δεις.",
  interrupted:
    "Σταμάτησε. Ο συλλέκτης μπορεί να πήρε ένα μέρος. Τίποτα δεν στέλνει μόνο του το υπόλοιπο.",
  taken: (taken, host) => `Στάλθηκε: ο ${host} πήρε ${many(taken, "βήμα", "βήματα")}.`,
  someRejected: (taken, rejected, host) =>
    `Ο ${host} πήρε ${many(taken, "βήμα", "βήματα")} και λέει ότι δεν πήρε ${rejected}. Τίποτα δεν τα ξαναστέλνει μόνο του.`,
  refused: {
    address: () => "Η διεύθυνση δεν μπορεί να χρησιμοποιηθεί.",
    key: () => "Το κλειδί του συλλέκτη δεν διαβάστηκε από τα αποθηκευμένα κλειδιά.",
    redirect: (host, status) =>
      `Ο ${host} απάντησε ${status}: μας στέλνει σε άλλη διεύθυνση. Δεν την ακολουθήσαμε. Γράψε τη σωστή στο ${FILE}.`,
    status: (host, status) => `Ο ${host} δεν το πήρε: απάντησε ${status}.`,
    certificate: (host) => `Το πιστοποιητικό ή η κρυπτογράφηση του ${host} δεν είναι εντάξει.`,
    no_connection: (host) => `Δεν υπάρχει σύνδεση με τον ${host}.`,
    proxy: (host) => `Ο διαμεσολαβητής του config/network.json δεν ανοίγει δρόμο προς τον ${host}.`,
    timed_out: () => "Τελείωσε ο χρόνος για όλη την αποστολή, και το υπόλοιπο δεν στάλθηκε.",
    stopped: () => "Σταμάτησε, και το υπόλοιπο δεν στάλθηκε.",
  },
  unknown: {
    timed_out: (host) => `Ο ${host} δεν έδωσε ολόκληρη απάντηση στην ώρα του.`,
    broke_off: (host) => `Η σύνδεση με τον ${host} κόπηκε πριν από το τέλος της απάντησης.`,
    too_long: (host) => `Η απάντηση του ${host} ήταν πολύ μεγάλη και δεν διαβάστηκε ως το τέλος.`,
    not_otlp: (host) => `Η απάντηση του ${host} δεν είναι συλλέκτη. Κοίτα τη διεύθυνση.`,
    gateway: (host, status) =>
      `Ο ${host} απάντησε ${status}: κάτι ανάμεσα σε αυτόν και στον συλλέκτη τα παράτησε.`,
    stopped: () => "Σταμάτησε την ώρα που στελνόταν.",
  },
  maybe: "Κανείς δεν μπορεί να πει αν το πήρε, και τίποτα δεν το ξαναστέλνει μόνο του.",
  before: (taken, rejected) =>
    rejected === 0
      ? `Πριν από αυτό είχε πάρει ${many(taken, "βήμα", "βήματα")}.`
      : `Πριν από αυτό είχαν φύγει ${many(taken + rejected, "βήμα", "βήματα")}: πήρε ${taken} και δεν πήρε ${rejected}.`,
  lost: "Ο πυρήνας τελείωσε ή δεν απάντησε την ώρα που στελνόταν.",
};

export type ExportWords = typeof EN;

export const exportWords = (language: Language): ExportWords => (language === "el" ? EL : EN);
