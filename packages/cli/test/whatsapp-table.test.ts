/**
 * The table of the six functions of the WhatsApp channel (plan §13, R55). Every row is one message of the owner in and one answer out,
 * through the whole channel, with the real kernel of the workshop: the answer is what the product sends back. The table names the function,
 * the language, the case, the message, and the answer that is expected. An answer is expected as the words of the product (`WORDS`, the same
 * table that the channel reads), as a text that the run writes, or as a pattern for the answers that have a value of their own (the time of
 * the status line, the mode of the voice). A case that gets no answer is named as such, and a marker message shows that the channel is still
 * there. Only the speech program and the core's answer to free text are stand-ins, and they are labelled where they are made.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SimClock } from "@harness/cron";
import { type VoiceFlag, VoiceFlags, VoiceProgram } from "@harness/gateways";
import { memoryPortOf } from "@harness/gateways/whatsapp";
import { BRAND, type ContractTypes } from "@harness/protocol";
import { MemoryProgram } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import { startWhatsapp, type WhatsAppChannel } from "../../gateways/src/whatsapp/channel.ts";
import { allowApprovals } from "../../gateways/src/whatsapp/device.ts";
import { answerWithTask } from "../../gateways/src/whatsapp/task.ts";
import { languageOf, say, WORDS } from "../../gateways/src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { playedTransport } from "../../gateways/test/support/played-transport.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { phoneTasks } from "../src/gateway/phone-task.ts";
import { reviewPort } from "../src/gateway/review.ts";
import { projectId } from "../src/work/project.ts";
import { Changes, SETTING, settingOf } from "./support/changes.ts";
import { Workshop, writes } from "./support/workshop.ts";

type Lang = "en" | "el";
type Key = keyof typeof WORDS.en;
type Expect =
  | { readonly text: string }
  | { readonly words: Key; readonly fields?: Readonly<Record<string, string>> }
  | { readonly pattern: RegExp }
  | { readonly none: true };

interface Case {
  readonly fn: 1 | 2 | 3 | 4 | 5 | 6;
  readonly lang: Lang;
  readonly case: string;
  /** The message of the owner. For a voice note: the words that the speech program hears. */
  readonly send: string;
  readonly expect: Expect;
  readonly voice?: boolean;
  /** Function 1: the file that the run writes before it answers. */
  readonly writes?: string;
  /** Other fields of the message: a quote, a forward, a group, another sender. */
  readonly over?: Readonly<Record<string, unknown>>;
}

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const OTHER_ID = "15555550102@s.whatsapp.net";
const GROUP_ID = "120363000000000001@g.us";
const START = "2026-12-25T07:00:00Z";
const ZONE = "Europe/Athens";
const TIMEOUT = 60_000;
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const PYTHON = {
  command: join(ROOT, ".venv/bin/python"),
  args: ["-m", "harness_memory"],
  cwd: join(ROOT, "python"),
};
const STAND_IN = fileURLToPath(
  new URL("../../gateways/test/support/speech-stand-in.mjs", import.meta.url),
);
const AUDIO = new Uint8Array([79, 103, 103, 83]);
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};
const SUBSCRIPTIONS = { destinations: ["15555550100"], max_days: 30 };
const STATUS = /Connections \d+ of \d+/u;

/** The table. Function, language, case, message, expected answer: the tests below are built from these rows only. */
const TABLE: readonly Case[] = [
  // 1. Coding from the phone: a message starts a run in its own branch; the answer is the run's own words.
  {
    fn: 1,
    lang: "en",
    case: "a note is written in a file of the project",
    send: "write a note in en-1.txt",
    writes: "en-1.txt",
    expect: { text: "Wrote en-1.txt." },
  },
  {
    fn: 1,
    lang: "en",
    case: "a second note in a second file",
    send: "write a note in en-2.txt",
    writes: "en-2.txt",
    expect: { text: "Wrote en-2.txt." },
  },
  {
    fn: 1,
    lang: "en",
    case: "a third note",
    send: "write a note in en-3.txt",
    writes: "en-3.txt",
    expect: { text: "Wrote en-3.txt." },
  },
  {
    fn: 1,
    lang: "en",
    case: "a fourth note",
    send: "write a note in en-4.txt",
    writes: "en-4.txt",
    expect: { text: "Wrote en-4.txt." },
  },
  {
    fn: 1,
    lang: "en",
    case: "a fifth note",
    send: "write a note in en-5.txt",
    writes: "en-5.txt",
    expect: { text: "Wrote en-5.txt." },
  },
  {
    fn: 1,
    lang: "en",
    case: "a sixth note",
    send: "write a note in en-6.txt",
    writes: "en-6.txt",
    expect: { text: "Wrote en-6.txt." },
  },
  {
    fn: 1,
    lang: "en",
    case: "a seventh note",
    send: "write a note in en-7.txt",
    writes: "en-7.txt",
    expect: { text: "Wrote en-7.txt." },
  },
  {
    fn: 1,
    lang: "en",
    case: "an eighth note",
    send: "write a note in en-8.txt",
    writes: "en-8.txt",
    expect: { text: "Wrote en-8.txt." },
  },
  {
    fn: 1,
    lang: "en",
    case: "a ninth note",
    send: "write a note in en-9.txt",
    writes: "en-9.txt",
    expect: { text: "Wrote en-9.txt." },
  },
  {
    fn: 1,
    lang: "en",
    case: "a tenth note",
    send: "write a note in en-10.txt",
    writes: "en-10.txt",
    expect: { text: "Wrote en-10.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "μια σημείωση σε αρχείο του έργου",
    send: "γράψε μια σημείωση στο el-1.txt",
    writes: "el-1.txt",
    expect: { text: "Έγραψα το el-1.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "δεύτερη σημείωση",
    send: "γράψε μια σημείωση στο el-2.txt",
    writes: "el-2.txt",
    expect: { text: "Έγραψα το el-2.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "τρίτη σημείωση",
    send: "γράψε μια σημείωση στο el-3.txt",
    writes: "el-3.txt",
    expect: { text: "Έγραψα το el-3.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "τέταρτη σημείωση",
    send: "γράψε μια σημείωση στο el-4.txt",
    writes: "el-4.txt",
    expect: { text: "Έγραψα το el-4.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "πέμπτη σημείωση",
    send: "γράψε μια σημείωση στο el-5.txt",
    writes: "el-5.txt",
    expect: { text: "Έγραψα το el-5.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "έκτη σημείωση",
    send: "γράψε μια σημείωση στο el-6.txt",
    writes: "el-6.txt",
    expect: { text: "Έγραψα το el-6.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "έβδομη σημείωση",
    send: "γράψε μια σημείωση στο el-7.txt",
    writes: "el-7.txt",
    expect: { text: "Έγραψα το el-7.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "όγδοη σημείωση",
    send: "γράψε μια σημείωση στο el-8.txt",
    writes: "el-8.txt",
    expect: { text: "Έγραψα το el-8.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "ένατη σημείωση",
    send: "γράψε μια σημείωση στο el-9.txt",
    writes: "el-9.txt",
    expect: { text: "Έγραψα το el-9.txt." },
  },
  {
    fn: 1,
    lang: "el",
    case: "δέκατη σημείωση",
    send: "γράψε μια σημείωση στο el-10.txt",
    writes: "el-10.txt",
    expect: { text: "Έγραψα το el-10.txt." },
  },

  // 2. Voice notes and the voice setting. A voice note is heard, and its words are answered as a request (the core's answer, a stand-in).
  {
    fn: 2,
    lang: "en",
    case: "a voice note about the build is answered with sound and text",
    send: "what is the status of the build",
    voice: true,
    expect: { text: "answer to what is the status of the build" },
  },
  {
    fn: 2,
    lang: "en",
    case: "a voice note asks for a summary",
    send: "write a short summary of the day",
    voice: true,
    expect: { text: "answer to write a short summary of the day" },
  },
  {
    fn: 2,
    lang: "en",
    case: "a voice note asks for the next meeting",
    send: "when is the next meeting",
    voice: true,
    expect: { text: "answer to when is the next meeting" },
  },
  {
    fn: 2,
    lang: "en",
    case: "a voice note asks what changed",
    send: "what changed in the project today",
    voice: true,
    expect: { text: "answer to what changed in the project today" },
  },
  {
    fn: 2,
    lang: "en",
    case: "a voice note asks for the open tasks",
    send: "show me the open tasks",
    voice: true,
    expect: { text: "answer to show me the open tasks" },
  },
  {
    fn: 2,
    lang: "en",
    case: "/voice auto is answered with its words",
    send: "/voice auto",
    expect: { text: "Answers: text for a written message, sound and text for a voice note." },
  },
  {
    fn: 2,
    lang: "en",
    case: "/voice text is answered with its words",
    send: "/voice text",
    expect: { text: "Answers: always text." },
  },
  {
    fn: 2,
    lang: "en",
    case: "/voice audio is answered with its words",
    send: "/voice audio",
    expect: { text: "Answers: always sound, and text only when no sound can be sent." },
  },
  {
    fn: 2,
    lang: "en",
    case: "/voice with an unknown mode is refused",
    send: "/voice loud",
    expect: { words: "unknown_command" },
  },
  {
    fn: 2,
    lang: "en",
    case: "/voice with two words is refused",
    send: "/voice auto please",
    expect: { words: "unknown_command" },
  },
  {
    fn: 2,
    lang: "el",
    case: "φωνητικό για το έργο",
    send: "πού είναι το αρχείο",
    voice: true,
    expect: { text: "answer to πού είναι το αρχείο" },
  },
  {
    fn: 2,
    lang: "el",
    case: "φωνητικό για περίληψη",
    send: "γράψε μια σύντομη περίληψη",
    voice: true,
    expect: { text: "answer to γράψε μια σύντομη περίληψη" },
  },
  {
    fn: 2,
    lang: "el",
    case: "φωνητικό για συνάντηση",
    send: "πότε είναι η επόμενη συνάντηση",
    voice: true,
    expect: { text: "answer to πότε είναι η επόμενη συνάντηση" },
  },
  {
    fn: 2,
    lang: "el",
    case: "φωνητικό για αλλαγές",
    send: "τι άλλαξε σήμερα στο έργο",
    voice: true,
    expect: { text: "answer to τι άλλαξε σήμερα στο έργο" },
  },
  {
    fn: 2,
    lang: "el",
    case: "φωνητικό για εκκρεμότητες",
    send: "δείξε μου τις εκκρεμείς εργασίες",
    voice: true,
    expect: { text: "answer to δείξε μου τις εκκρεμείς εργασίες" },
  },
  {
    fn: 2,
    lang: "el",
    case: "/voice με λέξη ελληνική δεν αλλάζει τη ρύθμιση",
    send: "/voice auto ναι",
    expect: { words: "unknown_command" },
  },
  {
    fn: 2,
    lang: "el",
    case: "/voice κείμενο δεν είναι ρύθμιση",
    send: "/voice κείμενο",
    expect: { words: "unknown_command" },
  },
  {
    fn: 2,
    lang: "el",
    case: "/voice ήχος δεν είναι ρύθμιση",
    send: "/voice ήχος",
    expect: { words: "unknown_command" },
  },
  {
    fn: 2,
    lang: "el",
    case: "/voice text με λέξη ελληνική",
    send: "/voice text τώρα",
    expect: { words: "unknown_command" },
  },
  {
    fn: 2,
    lang: "el",
    case: "/voice audio με λέξη ελληνική",
    send: "/voice audio ναι",
    expect: { words: "unknown_command" },
  },

  // 3. Review of changes: a device of the owner is paired, and the card has the code of the kernel's question. The rows are one talk: the English
  // one ends with a yes and with taking the change back, the Greek one with a no.
  {
    fn: 3,
    lang: "en",
    case: "diff shows the lines of the card",
    send: "diff SIS-$N",
    expect: { words: "change_diff_head" },
  },
  {
    fn: 3,
    lang: "en",
    case: "a yes without the code is refused",
    send: "approve SIS-$N",
    expect: { words: "refused_code" },
  },
  {
    fn: 3,
    lang: "en",
    case: "a wrong code is refused",
    send: "approve SIS-$N ABCD-0000",
    expect: { words: "change_code_wrong" },
  },
  {
    fn: 3,
    lang: "en",
    case: "words behind the code are not dropped, and the answer says so",
    send: "approve SIS-$N $CODE but only tonight",
    expect: { words: "refused_more_words" },
  },
  {
    fn: 3,
    lang: "en",
    case: "a reject without a reason asks for one",
    send: "reject SIS-$N",
    expect: { words: "change_reason_needed" },
  },
  {
    fn: 3,
    lang: "en",
    case: "a quoted answer is not taken",
    send: "approve SIS-$N $CODE",
    over: { reply_to: "WA-1" },
    expect: { words: "refused_quote" },
  },
  {
    fn: 3,
    lang: "en",
    case: "a forwarded answer begins no run and is not taken",
    send: "approve SIS-$N $CODE",
    over: { forwarded: true },
    expect: { words: "task_forwarded" },
  },
  {
    fn: 3,
    lang: "en",
    case: "an answer in a group changes nothing",
    send: "approve SIS-$N $CODE",
    over: { chat_kind: "group", chat_id: GROUP_ID },
    expect: { none: true },
  },
  {
    fn: 3,
    lang: "en",
    case: "another person's answer changes nothing",
    send: "approve SIS-$N $CODE",
    over: { sender_id: OTHER_ID, chat_id: OTHER_ID },
    expect: { none: true },
  },
  {
    fn: 3,
    lang: "en",
    case: "a yes with the code, after the lines have come, approves the change",
    send: "approve SIS-$N $CODE",
    expect: { words: "change_approved" },
  },
  {
    fn: 3,
    lang: "en",
    case: "a second answer hears that the change is decided",
    send: "reject SIS-$N not good enough",
    expect: { words: "change_closed" },
  },
  {
    fn: 3,
    lang: "en",
    case: "a rollback names the change and asks first",
    send: "rollback SIS-$N",
    expect: { words: "undo_say_yes" },
  },
  {
    fn: 3,
    lang: "en",
    case: "the yes to the rollback takes the change back",
    send: "yes",
    expect: { words: "undo_done" },
  },
  {
    fn: 3,
    lang: "el",
    case: "δες τις γραμμές της αλλαγής",
    send: "δες SIS-$N",
    expect: { words: "change_diff_head" },
  },
  {
    fn: 3,
    lang: "el",
    case: "ναι χωρίς τον κωδικό δεν γίνεται δεκτό",
    send: "ενέκρινε SIS-$N",
    expect: { words: "refused_code" },
  },
  {
    fn: 3,
    lang: "el",
    case: "λάθος κωδικός απορρίπτεται",
    send: "ενέκρινε SIS-$N ABCD-0000",
    expect: { words: "change_code_wrong" },
  },
  {
    fn: 3,
    lang: "el",
    case: "απόρριψη χωρίς αιτία ζητά αιτία",
    send: "απέρριψε SIS-$N",
    expect: { words: "change_reason_needed" },
  },
  {
    fn: 3,
    lang: "el",
    case: "απάντηση με παράθεση δεν γίνεται δεκτή",
    send: "ενέκρινε SIS-$N $CODE",
    over: { reply_to: "WA-1" },
    expect: { words: "refused_quote" },
  },
  {
    fn: 3,
    lang: "el",
    case: "προωθημένη απάντηση δεν ξεκινά εργασία",
    send: "ενέκρινε SIS-$N $CODE",
    over: { forwarded: true },
    expect: { words: "task_forwarded" },
  },
  {
    fn: 3,
    lang: "el",
    case: "απάντηση σε ομάδα δεν αλλάζει τίποτα",
    send: "ενέκρινε SIS-$N $CODE",
    over: { chat_kind: "group", chat_id: GROUP_ID },
    expect: { none: true },
  },
  {
    fn: 3,
    lang: "el",
    case: "απάντηση άλλου προσώπου δεν αλλάζει τίποτα",
    send: "ενέκρινε SIS-$N $CODE",
    over: { sender_id: OTHER_ID, chat_id: OTHER_ID },
    expect: { none: true },
  },
  {
    fn: 3,
    lang: "el",
    case: "με λέξη μετά τον κωδικό το ναι δεν γίνεται δεκτό, και λέει γιατί",
    send: "ενέκρινε SIS-$N $CODE ναι",
    expect: { words: "refused_more_words" },
  },
  {
    fn: 3,
    lang: "el",
    case: "απόρριψη με αιτία τελειώνει την αλλαγή",
    send: "απέρριψε SIS-$N δεν είναι καλό",
    expect: { words: "change_rejected" },
  },
  {
    fn: 3,
    lang: "el",
    case: "αναίρεση μιας αλλαγής που δεν μπήκε ποτέ λέει ότι δεν είναι σε χρήση",
    send: "αναίρεσε SIS-$N",
    expect: { words: "undo_over" },
  },

  // 4. Alerts: the subscription of the owner's alerts to a number that the owner allowed.
  {
    fn: 4,
    lang: "en",
    case: "a subscription for seven days",
    send: "/subscribe 15555550100 7",
    expect: {
      words: "subscribe_done",
      fields: { destination: "15555550100", until: "2027-01-01 07:00" },
    },
  },
  {
    fn: 4,
    lang: "en",
    case: "a subscription for thirty days",
    send: "/subscribe 15555550100 30",
    expect: {
      words: "subscribe_done",
      fields: { destination: "15555550100", until: "2027-01-24 07:00" },
    },
  },
  {
    fn: 4,
    lang: "en",
    case: "zero days is refused",
    send: "/subscribe 15555550100 0",
    expect: { words: "subscribe_days", fields: { max: "30" } },
  },
  {
    fn: 4,
    lang: "en",
    case: "thirty-one days is refused",
    send: "/subscribe 15555550100 31",
    expect: { words: "subscribe_days", fields: { max: "30" } },
  },
  {
    fn: 4,
    lang: "en",
    case: "a text for days is refused",
    send: "/subscribe 15555550100 x",
    expect: { words: "subscribe_days", fields: { max: "30" } },
  },
  {
    fn: 4,
    lang: "en",
    case: "a number that the owner did not allow is refused",
    send: "/subscribe 15555550101 7",
    expect: { words: "subscribe_destination" },
  },
  {
    fn: 4,
    lang: "en",
    case: "another allowed-looking number is refused",
    send: "/subscribe 15555550102 7",
    expect: { words: "subscribe_destination" },
  },
  {
    fn: 4,
    lang: "en",
    case: "/subscribe without its two parts is refused",
    send: "/subscribe",
    expect: { words: "unknown_command" },
  },
  {
    fn: 4,
    lang: "en",
    case: "/unsubscribe stops the alerts",
    send: "/unsubscribe",
    expect: { words: "unsubscribe_done" },
  },
  {
    fn: 4,
    lang: "en",
    case: "/unsubscribe with a word after it is refused",
    send: "/unsubscribe now",
    expect: { words: "unknown_command" },
  },
  {
    fn: 4,
    lang: "el",
    case: "αριθμός που δεν επιτρέπεται, με ελληνικές μέρες",
    send: "/subscribe 15555550101 επτά",
    expect: { words: "subscribe_destination" },
  },
  {
    fn: 4,
    lang: "el",
    case: "άλλος αριθμός, με ελληνικές μέρες",
    send: "/subscribe 15555550102 επτά",
    expect: { words: "subscribe_destination" },
  },
  {
    fn: 4,
    lang: "el",
    case: "ελληνικές μέρες δεν είναι αριθμός",
    send: "/subscribe 15555550100 επτά",
    expect: { words: "subscribe_days", fields: { max: "30" } },
  },
  {
    fn: 4,
    lang: "el",
    case: "δέκα μέρες με λέξεις δεν δέχονται",
    send: "/subscribe 15555550100 δέκα",
    expect: { words: "subscribe_days", fields: { max: "30" } },
  },
  {
    fn: 4,
    lang: "el",
    case: "μηδέν με λέξη ελληνική",
    send: "/subscribe 15555550100 μηδέν",
    expect: { words: "subscribe_days", fields: { max: "30" } },
  },
  {
    fn: 4,
    lang: "el",
    case: "τριάντα μία με λέξη ελληνική",
    send: "/subscribe 15555550100 τριάντα-ένα",
    expect: { words: "subscribe_days", fields: { max: "30" } },
  },
  {
    fn: 4,
    lang: "el",
    case: "όνομα αντί για αριθμό",
    send: "/subscribe όνομα επτά",
    expect: { words: "subscribe_destination" },
  },
  {
    fn: 4,
    lang: "el",
    case: "ελληνική λέξη ως μέρες",
    send: "/subscribe 15555550100 ναι",
    expect: { words: "subscribe_days", fields: { max: "30" } },
  },
  {
    fn: 4,
    lang: "el",
    case: "/unsubscribe με ελληνική λέξη",
    send: "/unsubscribe ναι",
    expect: { words: "unknown_command" },
  },
  {
    fn: 4,
    lang: "el",
    case: "/unsubscribe με ελληνική λέξη τώρα",
    send: "/unsubscribe τώρα",
    expect: { words: "unknown_command" },
  },

  // 5. The assistant: reminders are offered in words and kept only by a yes; the memory answers what is confirmed.
  {
    fn: 5,
    lang: "en",
    case: "a reminder for tomorrow at nine is offered in words",
    send: "remind me tomorrow at 9 to call Yannis",
    expect: { words: "reminder_offer" },
  },
  {
    fn: 5,
    lang: "en",
    case: "a reminder for tomorrow at ten is offered in words",
    send: "remind me tomorrow at 10 to send the report",
    expect: { words: "reminder_offer" },
  },
  {
    fn: 5,
    lang: "en",
    case: "two times in one sentence are asked again",
    send: "remind me tomorrow at 9 and at 10 to call",
    expect: { words: "reminder_unclear" },
  },
  {
    fn: 5,
    lang: "en",
    case: "a time that has passed is asked again",
    send: "remind me yesterday at 9 to call",
    expect: { words: "reminder_past" },
  },
  {
    fn: 5,
    lang: "en",
    case: "the list of reminders is empty",
    send: "list my reminders",
    expect: { words: "reminder_list_none" },
  },
  {
    fn: 5,
    lang: "en",
    case: "a reminder that does not exist is not stopped",
    send: "stop the reminder call Yannis",
    expect: { words: "reminder_stop_none" },
  },
  {
    fn: 5,
    lang: "en",
    case: "a note waits for the owner's confirmation",
    send: "/remember the door code is 4417",
    expect: { words: "memory_waiting" },
  },
  {
    fn: 5,
    lang: "en",
    case: "a question finds nothing confirmed",
    send: "/recall door",
    expect: { words: "memory_none" },
  },
  {
    fn: 5,
    lang: "en",
    case: "a reminder at night is offered with its time",
    send: "remind me today at 23:30 to sleep",
    expect: { words: "reminder_offer" },
  },
  {
    fn: 5,
    lang: "en",
    case: "a reminder for tomorrow at eight is offered in words",
    send: "remind me tomorrow at 8 to take the car",
    expect: { words: "reminder_offer" },
  },
  {
    fn: 5,
    lang: "el",
    case: "υπενθύμιση για αύριο στις εννέα",
    send: "θύμισέ μου αύριο στις 9 να πάρω τηλέφωνο",
    expect: { words: "reminder_offer" },
  },
  {
    fn: 5,
    lang: "el",
    case: "υπενθύμιση για αύριο στις δέκα",
    send: "θύμισέ μου αύριο στις 10 να στείλω την αναφορά",
    expect: { words: "reminder_offer" },
  },
  {
    fn: 5,
    lang: "el",
    case: "δύο ώρες σε μία πρόταση ζητούν επανάληψη",
    send: "θύμισέ μου αύριο στις 9 και στις 10 να πάρω",
    expect: { words: "reminder_unclear" },
  },
  {
    fn: 5,
    lang: "el",
    case: "ώρα που πέρασε ζητά άλλη",
    send: "θύμισέ μου χθες στις 9 να πάρω",
    expect: { words: "reminder_past" },
  },
  {
    fn: 5,
    lang: "el",
    case: "η λίστα των υπενθυμίσεων είναι κενή",
    send: "δείξε τις υπενθυμίσεις μου",
    expect: { words: "reminder_list_none" },
  },
  {
    fn: 5,
    lang: "el",
    case: "υπενθύμιση που δεν υπάρχει δεν σταματά",
    send: "σταμάτα την υπενθύμιση να πάρω",
    expect: { words: "reminder_stop_none" },
  },
  {
    fn: 5,
    lang: "el",
    case: "σημείωση περιμένει επιβεβαίωση",
    send: "/remember η πόρτα έχει κωδικό 4417",
    expect: { words: "memory_waiting" },
  },
  {
    fn: 5,
    lang: "el",
    case: "ερώτηση δεν βρίσκει επιβεβαιωμένη σημείωση",
    send: "/recall πόρτα",
    expect: { words: "memory_none" },
  },
  {
    fn: 5,
    lang: "el",
    case: "υπενθύμιση το βράδυ",
    send: "θύμισέ μου σήμερα στις 23:30 να κοιμηθώ",
    expect: { words: "reminder_offer" },
  },
  {
    fn: 5,
    lang: "el",
    case: "υπενθύμιση για αύριο στις οκτώ",
    send: "θύμισέ μου αύριο στις 8 να πάρω τη μαμά",
    expect: { words: "reminder_offer" },
  },

  // 6. Computer status: what the owner sees of the computer; the commands that this build does not take are refused.
  {
    fn: 6,
    lang: "en",
    case: "/status shows the connections, the memory and the sessions",
    send: "/status",
    expect: { pattern: STATUS },
  },
  {
    fn: 6,
    lang: "en",
    case: "/models says that no model is set up",
    send: "/models",
    expect: { words: "no_models" },
  },
  {
    fn: 6,
    lang: "en",
    case: "/screenshot is refused until the owner allows it at the computer",
    send: "/screenshot",
    expect: {
      words: "screenshot_off",
      fields: { command: `${BRAND.command} gateway whatsapp allow-screenshots` },
    },
  },
  {
    fn: 6,
    lang: "en",
    case: "/away on begins it in the kernel and says until when",
    send: "/away on",
    expect: { words: "away_on" },
  },
  {
    fn: 6,
    lang: "en",
    case: "/away off ends it",
    send: "/away off",
    expect: { words: "away_off" },
  },
  {
    fn: 6,
    lang: "en",
    case: "/status with a word after it is refused",
    send: "/status now",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "en",
    case: "/models with a word after it is refused",
    send: "/models please",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "en",
    case: "/screenshot with a word after it is refused",
    send: "/screenshot now",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "en",
    case: "an unknown slash command is refused",
    send: "/wave",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "en",
    case: "/help shows the commands",
    send: "/help",
    expect: { words: "help_title" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/status με ελληνική λέξη δεν είναι εντολή",
    send: "/status τώρα",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/models με ελληνική λέξη δεν είναι εντολή",
    send: "/models τώρα",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/screenshot με ελληνική λέξη δεν είναι εντολή",
    send: "/screenshot τώρα",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/λείπω ναι ανοίγει τη λειτουργία απουσίας και λέει έως πότε",
    send: "/λείπω ναι",
    expect: { words: "away_on" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/λείπω όχι την κλείνει",
    send: "/λείπω όχι",
    expect: { words: "away_off" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/away on με ελληνική λέξη δεν είναι εντολή",
    send: "/away on τώρα",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/away off με ελληνική λέξη δεν είναι εντολή",
    send: "/away off ναι",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/βοήθεια δείχνει τις εντολές",
    send: "/βοήθεια",
    expect: { words: "help_title" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/help με ελληνική λέξη",
    send: "/help βοήθεια",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/status με λέξη ναι",
    send: "/status ναι",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/models με λέξη ναι",
    send: "/models ναι",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "el",
    case: "/screenshot με λέξη ναι",
    send: "/screenshot ναι",
    expect: { words: "unknown_command" },
  },
  {
    fn: 6,
    lang: "el",
    case: "άγνωστη εντολή με ελληνική λέξη",
    send: "/wave αυτό",
    expect: { words: "unknown_command" },
  },
];

const rowsOf = (fn: Case["fn"], lang: Lang): Case[] =>
  TABLE.filter((row) => row.fn === fn && row.lang === lang);

/** The words that the table writes, with the blanks that are filled by the run: the number and the code of a card. */
function filled(message: string, values: Readonly<Record<string, string>>): string {
  return message.replace(/\$([A-Z]+)/gu, (match, name: string) => values[name] ?? match);
}

const literal = (value: string): string => value.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");

/** The pattern of an answer: a sentence of the words with its blanks open, or the text, or the pattern that the table gives. */
function patternOf(expect: Expect, lang: Lang): RegExp {
  if ("pattern" in expect) return expect.pattern;
  if ("none" in expect) throw new Error("a case without an answer has no pattern");
  if ("text" in expect) return new RegExp(literal(expect.text), "u");
  if (expect.fields !== undefined)
    return new RegExp(literal(say(expect.words, lang, expect.fields)), "u");
  const template = WORDS[lang][expect.words];
  return new RegExp(
    template
      .split(/\{[a-z_]+\}/u)
      .map(literal)
      .join("(.*?)"),
    "su",
  );
}

function scriptedText(row: Case): string {
  if (!("text" in row.expect)) throw new Error(`the run of ${row.case} must have a text`);
  return row.expect.text;
}

/** A text message of the owner in its own chat, as the channel receives it. */
function from(
  words: string,
  over: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  messageNumber += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-T${messageNumber}`,
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "text",
    text: words,
    received_at: START,
    ...over,
  };
}

/** A voice note of the owner in its own chat. */
function voiceFrom(): Record<string, unknown> {
  messageNumber += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-V${messageNumber}`,
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "voice",
    media_ref: `media-${messageNumber}`,
    received_at: START,
  };
}

let messageNumber = 0;

type Options = Parameters<typeof startWhatsapp>[0];

interface Setup {
  readonly shop: Workshop;
  readonly channel: FakeChannel;
  readonly clock: SimClock;
}

/** The channel of the owner's chat, on the kernel of the workshop. The answer is the core's; a row of another function may give its own. */
function optionsOf(setup: Setup, answer: Options["answer"], extra: Partial<Options> = {}): Options {
  return {
    kernel: setup.shop.at.system,
    appHome: setup.shop.at.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock: setup.clock,
    url: setup.channel.url,
    transport: playedTransport(setup.channel.url),
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    answer,
    projects: async () => [{ project_id: projectId(setup.shop.root), name: "harness" }],
    note: () => undefined,
    pauseMs: 20,
    ...extra,
  };
}

/** The real task of the phone: a text starts a run of the project, as the gateway starts it. The stop of the run is the close of the channel. */
function realAnswer(setup: Setup, closing: AbortSignal): Options["answer"] {
  return answerWithTask(
    phoneTasks({
      io: { env: setup.shop.env, interrupted: new AbortController().signal },
      system: setup.shop.at.system,
      projects: async () => [{ project_id: projectId(setup.shop.root), root: setup.shop.root }],
      words: [],
      localOnly: false,
      closing,
    }),
  );
}

/** The deliveries of the channel since a count: the texts of the answers, in order. */
const since = (channel: FakeChannel, before: number): string =>
  channel
    .arrived()
    .slice(before)
    .map((delivery) => delivery.text)
    .join("\n");

/**
 * One row through the whole channel: the message in, the answer out. A case without an answer sends a marker command after it, and
 * checks that only the marker's answer came back, so that a silent refusal is not mistaken for a stopped channel.
 */
async function exchange(
  channel: FakeChannel,
  row: Case,
  values: Readonly<Record<string, string>>,
  timeout: number,
): Promise<void> {
  const body = filled(row.send, values);
  if (languageOf(body) !== row.lang)
    throw new Error(`the message of ${row.case} is not in ${row.lang}`);
  const before = channel.arrived().length;
  const sounds = channel.sounds().length;
  channel.push(row.voice === true ? voiceFrom() : from(body, row.over));
  if ("none" in row.expect) {
    channel.push(from("/status"));
    await expect.poll(() => since(channel, before), { timeout }).toMatch(STATUS);
    for (const delivery of channel.arrived().slice(before)) expect(delivery.text).toMatch(STATUS);
    return;
  }
  const pattern = patternOf(row.expect, row.lang);
  await expect.poll(() => since(channel, before), { timeout }).toMatch(pattern);
  if (row.voice === true)
    await expect.poll(() => channel.sounds().length, { timeout }).toBeGreaterThan(sounds);
}

const CHANGE = "cand-table";

/** Closes what was opened, in order. An error of a close is not swallowed: it fails the test. */
async function finish(...closers: (() => unknown)[]): Promise<void> {
  for (const close of closers) await close();
}

/** The scene of a run: the file that the run writes, and the words it answers with. */
function runTurns(row: Case, index: number): unknown[] {
  if (row.writes === undefined) throw new Error(`the run of ${row.case} writes no file`);
  return [writes(row.writes, `${index}\n`, `w${index}`), says(text(scriptedText(row)))];
}

async function runRuns(lang: Lang): Promise<void> {
  const rows = rowsOf(1, lang);
  const shop = await Workshop.open({ keepsSecrets: false });
  const channel = await startFakeChannel();
  const closing = new AbortController();
  let running: WhatsAppChannel | undefined;
  try {
    await shop.scene(rows.flatMap(runTurns));
    await setWhatsApp(shop.at.owner, true);
    const setup: Setup = { shop, channel, clock: new SimClock(START) };
    running = await startWhatsapp(optionsOf(setup, realAnswer(setup, closing.signal)));
    for (const row of rows) await exchange(channel, row, {}, TIMEOUT);
  } finally {
    closing.abort();
    await finish(
      () => running?.close(),
      () => channel.close(),
      () => shop.close(),
      () => closeReplays(),
    );
  }
}

async function runVoice(lang: Lang): Promise<void> {
  const rows = rowsOf(2, lang);
  const shop = await Workshop.open({ keepsSecrets: false });
  let channel: FakeChannel | undefined;
  let running: WhatsAppChannel | undefined;
  try {
    await shop.scene([says(text("unused"))]);
    await setWhatsApp(shop.at.owner, true);
    const mark = join(shop.at.home, "stand-in.log");
    const flags = new VoiceFlags((["hear", "speak"] as const).map(flagRow));
    for (const row of rows) {
      // Each row has a channel of its own: a second start on the same fake channel left the second row without an answer.
      await finish(
        () => running?.close(),
        () => channel?.close(),
      );
      channel = await startFakeChannel();
      // stands in: the core's answer to a free text. The voice rows answer a transcript as a request; the run is in the rows of function 1.
      const answer: Options["answer"] = async (request) => `answer to ${request.text ?? ""}`;
      const voice: Options["voice"] = {
        program: new VoiceProgram({
          command: [process.execPath, STAND_IN],
          env: { STAND_IN_MARK: mark, STAND_IN_TEXT: row.send, STAND_IN_LANGUAGE: lang },
        }),
        flags: async () => flags,
        fetchSound: async () => AUDIO,
      };
      running = await startWhatsapp(
        optionsOf({ shop, channel, clock: new SimClock(START) }, answer, { voice }),
      );
      await exchange(channel, row, {}, TIMEOUT);
    }
  } finally {
    await finish(
      () => running?.close(),
      () => channel?.close(),
      () => shop.close(),
      () => closeReplays(),
    );
  }
}

/** A change that the owner has to decide, proposed and gated, and put before the owner by the kernel. */
async function waiting(changes: Changes, shop: Workshop, id: string): Promise<void> {
  await changes.propose(id, SETTING, settingOf(0.6, 900));
  await changes.decide(id, "accept");
  await changes.step("promotion.start_shadow", id, projectId(shop.root));
}

/** The number and the code of the card. The card comes by itself, as soon as the channel runs. */
async function cardValues(channel: FakeChannel): Promise<Record<string, string>> {
  const card = () =>
    channel
      .arrived()
      .map(({ text }) => /`approve SIS-(\d+) ([A-Z0-9-]{9})`/u.exec(text))
      .find((match) => match !== null);
  await expect.poll(card, { timeout: TIMEOUT }).toBeDefined();
  const [, number = "", code = ""] = card() ?? [];
  return { N: number, CODE: code };
}

async function runReview(lang: Lang): Promise<void> {
  const rows = rowsOf(3, lang);
  const shop = await Workshop.open({ keepsSecrets: true });
  const channel = await startFakeChannel();
  const closing = new AbortController();
  let running: WhatsAppChannel | undefined;
  try {
    const changes = await Changes.in(shop);
    await setWhatsApp(shop.at.owner, true);
    await allowApprovals(shop.at.owner, shop.at.system, shop.at.home);
    await waiting(changes, shop, CHANGE);
    const setup: Setup = { shop, channel, clock: new SimClock(START) };
    running = await startWhatsapp(
      optionsOf(setup, realAnswer(setup, closing.signal), {
        review: reviewPort(shop.at.system, shop.at.home),
      }),
    );
    const values = await cardValues(channel);
    for (const row of rows) await exchange(channel, row, values, TIMEOUT);
    // The kernel has what the last decision of the talk says.
    const { status } = await changes.story(CHANGE);
    expect(status).toBe(lang === "en" ? "rolled_back" : "rejected");
  } finally {
    closing.abort();
    await finish(
      () => running?.close(),
      () => channel.close(),
      () => shop.close(),
      () => closeReplays(),
    );
  }
}

async function runAlerts(lang: Lang): Promise<void> {
  const rows = rowsOf(4, lang);
  const shop = await Workshop.open({ keepsSecrets: false });
  const channel = await startFakeChannel();
  const closing = new AbortController();
  let running: WhatsAppChannel | undefined;
  try {
    await shop.scene([says(text("unused"))]);
    await setWhatsApp(shop.at.owner, true);
    const setup: Setup = { shop, channel, clock: new SimClock(START) };
    running = await startWhatsapp(
      optionsOf(setup, realAnswer(setup, closing.signal), { subscriptions: SUBSCRIPTIONS }),
    );
    for (const row of rows) await exchange(channel, row, {}, TIMEOUT);
  } finally {
    closing.abort();
    await finish(
      () => running?.close(),
      () => channel.close(),
      () => shop.close(),
      () => closeReplays(),
    );
  }
}

async function runAssistant(lang: Lang): Promise<void> {
  const rows = rowsOf(5, lang);
  const shop = await Workshop.open({ keepsSecrets: false });
  const channel = await startFakeChannel();
  const closing = new AbortController();
  const phone = memoryPortOf(
    new MemoryProgram({
      command: PYTHON.command,
      args: [...PYTHON.args, "--app-home", shop.at.home],
      cwd: PYTHON.cwd,
    }),
  );
  let running: WhatsAppChannel | undefined;
  try {
    await shop.scene([says(text("unused"))]);
    await setWhatsApp(shop.at.owner, true);
    const setup: Setup = { shop, channel, clock: new SimClock(START) };
    running = await startWhatsapp(
      optionsOf(setup, realAnswer(setup, closing.signal), { memory: phone, timezone: ZONE }),
    );
    for (const row of rows) await exchange(channel, row, {}, TIMEOUT);
  } finally {
    closing.abort();
    await finish(
      () => running?.close(),
      () => channel.close(),
      () => phone.close(),
      () => shop.close(),
      () => closeReplays(),
    );
  }
}

async function runStatus(lang: Lang): Promise<void> {
  const rows = rowsOf(6, lang);
  const shop = await Workshop.open({ keepsSecrets: false });
  const channel = await startFakeChannel();
  const closing = new AbortController();
  let running: WhatsAppChannel | undefined;
  try {
    await shop.scene([says(text("unused"))]);
    await setWhatsApp(shop.at.owner, true);
    // Away mode ends by the clock of the kernel, which no test moves. So this owner writes now, and not on the day of the other rows.
    const now = new Date().toISOString();
    const setup: Setup = { shop, channel, clock: new SimClock(now) };
    running = await startWhatsapp(optionsOf(setup, realAnswer(setup, closing.signal)));
    for (const row of rows)
      await exchange(channel, { ...row, over: { received_at: now, ...row.over } }, {}, TIMEOUT);
  } finally {
    closing.abort();
    await finish(
      () => running?.close(),
      () => channel.close(),
      () => shop.close(),
      () => closeReplays(),
    );
  }
}

type FeatureFlag = ContractTypes["FeatureFlag"];

/** A voice switch that the owner has turned on, as the protocol stores it. */
function flagRow(flag: VoiceFlag): FeatureFlag {
  return {
    flag_id: flag === "hear" ? "voice.hear" : "voice.speak",
    model_id: "*",
    value: { kind: "switch", value: true },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
    times_fired_30d: 0,
    updated_at: START,
  };
}

describe("the table of the six functions on WhatsApp", () => {
  it(
    "function 1, coding from the phone, English: each message starts a run that writes its file and answers",
    () => runRuns("en"),
    900_000,
  );
  it(
    "function 1, coding from the phone, Greek: each message starts a run that writes its file and answers",
    () => runRuns("el"),
    900_000,
  );
  it(
    "function 2, voice notes and the voice setting, English: a voice note is heard and answered, and a setting is answered in words",
    () => runVoice("en"),
    300_000,
  );
  it(
    "function 2, voice notes and the voice setting, Greek: a voice note is heard and answered, and a setting is answered in words",
    () => runVoice("el"),
    300_000,
  );
  it(
    "function 3, review of changes, English: the lines, the refusals, a yes with the code of the card, and the change taken back in two steps",
    () => runReview("en"),
    300_000,
  );
  it(
    "function 3, review of changes, Greek: the lines, the refusals, and a no with its reason",
    () => runReview("el"),
    300_000,
  );
  it(
    "function 4, alerts, English: the subscriptions answer with the destination and the day, and a refusal names what is wrong",
    () => runAlerts("en"),
    300_000,
  );
  it(
    "function 4, alerts, Greek: the subscriptions answer with the destination and the day, and a refusal names what is wrong",
    () => runAlerts("el"),
    300_000,
  );
  it(
    "function 5, the assistant, reminders and memory, English: a reminder is offered in words and the memory answers",
    () => runAssistant("en"),
    300_000,
  );
  it(
    "function 5, the assistant, reminders and memory, Greek: a reminder is offered in words and the memory answers",
    () => runAssistant("el"),
    300_000,
  );
  it(
    "function 6, computer status, English: /status, /models, /screenshot and /away answer, and an extra word is refused",
    () => runStatus("en"),
    300_000,
  );
  it(
    "function 6, computer status, Greek: a status command with a Greek word is refused in Greek",
    () => runStatus("el"),
    300_000,
  );
});
