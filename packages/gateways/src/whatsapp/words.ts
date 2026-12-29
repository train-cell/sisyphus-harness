/**
 * Every sentence that a person sees on WhatsApp (plan H15, M6.4 brief). One table in English and one in Greek, with the same keys and the
 * same blanks: a blank is written `{name}`. A message that has no blank filled is refused, so no half sentence reaches a person.
 */

import { CHANGE_WORDS } from "./change-words.ts";

export type Language = "el" | "en" | "both";

export const WORDS = {
  en: {
    notice:
      "WhatsApp may restrict or close an account that uses an unofficial client. This plugin uses one (Baileys). Pairing your phone is your decision, and this program does not do it.",
    setup_switch_on: "1. The channel is on.",
    setup_switch_off: "1. The channel is off. Turn it on yourself with: {command}",
    setup_package:
      "2. The WhatsApp library is not in this program. You install the version you have checked, by hand (pending-live).",
    setup_pairing:
      "3. Pairing needs your phone and a code. This program stops here and pairs nothing. You do it yourself, in a separate process (pending-live).",
    cannot_hear: "I cannot listen to voice messages yet. Please write it as text.",
    unknown_command:
      "I know no command that is written so. Free text is a task, and /help shows the commands.",
    command_use: "It is written `{how}`: {what}.",
    screenshot_off:
      "Pictures of the program's page are off. You can allow them at the computer: {command}",
    screenshot_sent: "The picture has been sent to your chat.",
    screenshot_unsure: "I do not know whether the picture has arrived. If it has not, ask again.",
    screenshot_failed: "I could not take or send the picture. Try /status.",
    screenshot_no_browser:
      "There is no browser for this on the computer. At the computer, `gateway whatsapp allow-screenshots` says how to get it.",
    screenshot_caption: "What the harness does now. Private parts are hidden.",
    away_on: "Away mode is on until {until}.",
    away_awake: "The computer stays awake.",
    away_not_awake:
      "The computer is not kept awake, because the program for that does not run there: when it falls asleep, the work waits.",
    away_may_cron: "Your scheduled jobs may begin meanwhile.",
    away_no_program:
      "No scheduled job begins, because the lasting program does not run: daemon start, at the computer.",
    away_may_trials: "The tests of its own changes may begin too.",
    away_may_nothing: "Nothing new begins meanwhile.",
    away_no_right: "It gives no right to anything: what needs your yes waits for you.",
    away_off: "Away mode is off. The computer may sleep again.",
    away_low:
      "Away mode was not switched on: the battery has {percent} %, and it needs 20 % or more.",
    away_no_reading: "Away mode was not switched on: the battery of the computer cannot be read.",
    away_too_old:
      "This message is older than the ten hours that away mode lasts, so nothing was switched on. Send it again if you want it now.",
    away_ended: "Away mode has ended since you sent this. Send it again if you want it now.",
    card: "[{id}] {summary}. Reply `approve {id} {code}`, `diff {id}` or `reject {id} <reason>`.",
    card_bare:
      "A yes or a no has to name its card, so nothing was decided. This waits for your answer:",
    word_not_typed:
      "A spoken yes or no does not count here, so nothing was decided. Please type it.",
    card_unclear:
      "A card is answered with the words that stand on it, so nothing was decided. Once more:",
    card_use:
      "A card is answered with its own words, so nothing was decided. [{id}] takes `diff {id}`, `approve {id} CODE` or `reject {id} <reason>`. The code is on its card.",
    diff_line: "[{id}] {summary}. It waits until {expires}.",
    approval_kernel_refused:
      "This answer was not taken, so nothing was approved. Look at the question on the computer.",
    refused_quote: "An answer that quotes another message is not taken. Send the command again.",
    refused_before_card:
      "This answer is older than its question. If you have read the card, send the answer again. If that does not help either, the clock of the computer is wrong: answer there.",
    refused_code: "This code is not the one of that question. Check the card and try again.",
    refused_more_words:
      "Nothing may stand behind the code, so this was no yes and nothing was approved: nobody would read a condition. Send only the command of the card for {id}.",
    refused_code_tries:
      "This code cannot be read as the code of that question: wrong tries on it so far: {tries}. Check the card and try again.",
    refused_too_many_codes:
      "There were too many wrong codes, so no code from here counts for fifteen minutes. Wait, or answer at the computer.",
    refused_short_only: "A code alone is not an answer. Send the whole command from the card.",
    refused_unknown: "There is no open question with that number.",
    refused_closed: "This question is closed: answered, or out of time. Ask again on the computer.",
    refused_foreign: "This question is for another person or project.",
    unknown_project: "There is no project named {name} here.",
    status_line:
      "Connections {clients} of {max}, memory free {memory}, load {load} per core, free disk {disk}, sessions {sessions}, models set up {models}, approvals waiting {approvals}.",
    disk_unknown: "not measured",
    models_line: "Models set up: {models}.",
    model_usual: "works when a task names none",
    models_unreadable:
      "The file with your models cannot be read, so no task can begin. At the computer, `{command}` says what is wrong with it.",
    no_models: "No model is set up yet.",
    models_speed: "Speed in the last 24 hours, at the last call of each: {calls}.",
    models_speed_later: "The speeds are still being read. Ask again in a minute.",
    speed: "{speed} tokens a second",
    speed_unknown: "not measured",
    ago_now: "just now",
    ago_minute: "1 min ago",
    ago_minutes: "{count} min ago",
    ago_hour: "1 h ago",
    ago_hours: "{count} h ago",
    card_at_computer: "[{id}] {summary}. Answer this at your computer: `{command}`.",
    ...CHANGE_WORDS.en,
    review_off: "Changes cannot be shown here: the program is not connected to them.",
    digest_head: "These changed by themselves since the last morning:",
    briefing_head: "Your briefing for today:",
    briefing_question: "Waiting for your answer: {kind}.",
    briefing_questions_none: "Nothing waits for your answer.",
    briefing_runs: "Runs since yesterday: {ended} ended, and {failed} of them did not succeed.",
    briefing_runs_least:
      "Runs since yesterday: at least {ended} ended, and at least {failed} of them did not succeed.",
    briefing_runs_none: "No run has ended since yesterday.",
    briefing_reminder: "Reminder at {time}: {name}.",
    briefing_reminders_none: "No reminder for today.",
    briefing_notes: "Notes that wait for your yes: {count}.",
    briefing_notes_none: "No note waits for your yes.",
    briefing_notes_off: "Notes: the memory program is not connected.",
    briefing_more: "and {count} more",
    briefing_unclear: "Say a time, for example: briefing every day at 08:00.",
    briefing_offer:
      "A briefing every day at {time} ({zone}), with the held alerts and the changes of the day. Say yes here to keep it.",
    briefing_kept: "Kept: a briefing every day at {time}.",
    briefing_off: "The briefing is off.",
    briefing_off_none: "There is no briefing to switch off.",
    help_briefing: "a daily briefing at a time, or off",
    digest_trying: "Being tried, no card: {ring}, {kind}, {summary}.",
    digest_in_use: "In use, decided alone, no card: {ring}, {kind}, {summary}.",
    digest_taken_back: "Taken back by itself: {ring}, {kind}, {summary}, because {why}.",
    digest_why_choice: "the new version could not choose where the old one could",
    digest_why_worse: "the sessions with it went worse than before",
    digest_why_other: "the trial did not hold up",
    reminder_offer:
      "I understood: remind you “{what}”. When: {schedule}. First: {first}. Time zone: {zone}. {notes} Reply yes to keep it.",
    reminder_unclear:
      "I could not tell the time. Say the time, for example: remind me tomorrow at 9 to …",
    reminder_past: "That moment has passed. Say a later time.",
    reminder_kept: "Kept. First: {first}.",
    reminder_expired: "That answer is too old to keep. Ask again.",
    reminder_not_saved: "The reminder was not kept. Ask for it once more.",
    reminder_dropped: "Not kept.",
    reminders_damaged:
      "The reminders file was damaged. It is kept as {name}, and the channel starts with an empty list; the reminders in the kernel are not changed.",
    reminder_list: "Your reminders:\n{lines}",
    reminder_list_none: "You have no reminders.",
    reminder_stop_none: "None of your reminders matches that.",
    reminder_stop_which: "Which one? {names}. Say part of its name.",
    reminder_stopped: "Stopped: {name}.",
    answer_at_computer: "This answer is not taken here. Answer it at your computer: `{command}`.",
    approval_allowed:
      "Your answer is recorded. The run that asked for it checks again before it goes on.",
    approval_rejected: "Refused, so it is not done. The run that asked hears that.",
    refused_owner_only:
      "This is for the owner. Only the owner's own chat can answer a card or change a setting.",
    answer_failed: "Something went wrong on the computer, so this may not be done. Send it again.",
    alerts_damaged:
      "The record of your alerts cannot be read, so the alerts wait on the computer. Send /subscribe <number> <days> to get them again, or /unsubscribe.",
    pair_question:
      "Pair your phone now? This starts a program of yours at this terminal, and then asks for the phone number.",
    pair_declined: "Nothing was paired.",
    pair_question_qr:
      "Show the code here, to scan with the phone? If not, you pair with the phone number.",
    pair_qr_hint:
      "Scan this code with WhatsApp on the phone (Linked devices, then Link a device). When the code changes, the new one takes its place here.",
    pair_qr_narrow:
      "The terminal is narrower than the code: the code needs {needed} columns and this terminal has {columns}. Make the window wider, or pair with the phone number instead. Nothing was paired.",
    pair_narrow_offer:
      "The terminal is too narrow for the code. Pair with the phone number instead?",
    pair_bad_phone:
      "A phone number is digits only, with its country code, for example 15555550101. Nothing was paired.",
    pair_ask_phone: "The phone number to pair, with its country code, digits only:",
    pair_code:
      "Enter this code in WhatsApp on the phone (Linked devices, then Link with phone number): {code}",
    pair_done:
      "The phone is paired. The session is kept in the folder of the channel, with rights only for you.",
    pair_timeout: "The pairing took too long, so nothing is kept. Run it again when you are ready.",
    pair_refused: "The phone was not paired: the account refused it, so nothing is kept.",
    pair_interrupted: "The pairing was stopped, so nothing is kept.",
    pair_busy:
      "Another pairing is under way on this computer, from a terminal or from the page, so this one has not begun. Stop that one there, or wait: it ends by itself, after {most} minutes at the latest.",
    pair_session_there:
      "A session is there already, so nothing is paired again. To pair a phone again, take the device back first with `gateway whatsapp remove`.",
    pair_library_missing:
      "The WhatsApp library is not installed, so there is nothing to pair with. Install it by hand first, with: {command}",
    pair_terminal:
      "Pairing starts only at a terminal, after your yes. Run `gateway whatsapp setup` there.",
    not_built: "This command is not connected in this build yet.",
    memory_none: "Nothing in the memory of this project answers that.",
    memory_found: "Found:\n{hits}",
    memory_waiting:
      "Saved. It waits for your confirmation before anyone can find it: \u201c{title}\u201d.",
    memory_refused: "This note is not kept.",
    memory_which_project:
      "Which project? Send it again with one of these in front, for example #name /recall …: {names}.",
    memory_no_project: "There is no project here yet. Open one on the computer first.",
    voice_off: "Voice notes are off, so please write your message.",
    voice_long: "This voice note is too long: send a shorter one or write it.",
    voice_failed: "I could not hear this voice note, so please write it.",
    voice_sound_not_sent: "The sound is not sent in this version: the answers come as text.",
    task_not_begun:
      "The task has not begun: no worker has taken it, so your project is not changed. Send the same message again in a while to hear how it went.",
    task_waits:
      "This waits its turn: an earlier message of this chat is still being worked on. It is kept, and its answer comes here.",
    task_waits_for_you: "The earlier work waits for your answer first:",
    task_done: "Done. The work is in its own branch, and your project is not changed.",
    task_done_plain: "Done.",
    task_done_same: "Done. No file was changed.",
    task_stopped: "The task did not finish: {why}. Your project is not changed.",
    task_why_failed: "it failed",
    task_why_cancelled: "it was stopped",
    task_why_undone: "a question had no yes",
    task_why_budget: "it has used all that it was given",
    task_why_other: "look at it on the computer",
    question_step: "a step of a task",
    question_merge: "the merge of a task",
    question_outside: "something that leaves this computer",
    question_screenshot: "a screenshot",
    question_change: "a change of the harness itself",
    question_other: "a question on the computer",
    task_checks: "Checks: {passed} passed, {failed} failed, {missing} not run.",
    task_no_checks: "Checks: none, because the project has no test command.",
    task_branch: "Branch {branch}: files changed: {files}, lines: +{added} -{removed}.",
    task_no_branch: "No copy of the project was made, so nothing is changed.",
    task_diff: "Part of the change:",
    task_review: "Review it here, on this computer: {reference}",
    task_forwarded:
      "This is a forwarded message, the words of someone else: say in your own words what should be done with it.",
    alerts_briefing: "The quiet hours are over. These {count} messages were held:",
    subscribe_off: "The owner has not set up alerts for other numbers, so nothing is subscribed.",
    subscribe_destination:
      "This number is not one that the owner has allowed for alerts. The allowed ones stand on the computer, in gateways/whatsapp/owner.json under subscriptions.destinations. Your own reminders and your briefing need none of it: they come to this chat.",
    subscribe_days: "Write from 1 to {max} days, for example /subscribe 15555550101 2.",
    subscribe_done: "Alerts go to {destination} until {until}.",
    unsubscribe_done:
      "Alerts are stopped. What you have asked for here yourself, a reminder or the briefing, still comes.",
    help_title: "Commands. Each one has an English and a Greek name, and both work:",
    help_help: "this list",
    help_status: "the computer: connections, memory, disk and waiting questions",
    help_models:
      "the models that are set up, with the status of those that were measured, and how fast each one was at its last call",
    help_away: "keeps the computer awake for ten hours while you are away, or ends that",
    help_screenshot:
      "a picture of this program's own page, when you have allowed it at the computer",
    help_subscribe: "alerts go to a number that the owner has allowed, for some days",
    help_unsubscribe: "alerts stop",
    help_recall: "what the memory of the project has on these words",
    help_remember: "a note for the memory of the project, found after your yes",
    help_voice:
      "how answers come: always text, always sound, or sound only for a voice note (auto)",
    help_other:
      "Other commands: diff SIS-n, approve SIS-n CODE, reject SIS-n reason, rollback SIS-n. Anything else is a task.",
  },
  el: {
    notice:
      "Το WhatsApp μπορεί να περιορίσει ή να κλείσει λογαριασμό που χρησιμοποιεί ανεπίσημο πρόγραμμα πελάτη. Αυτό το πρόσθετο χρησιμοποιεί ένα τέτοιο (Baileys). Τη σύνδεση του τηλεφώνου σου την αποφασίζεις εσύ, και αυτό το πρόγραμμα δεν την κάνει.",
    setup_switch_on: "1. Το κανάλι είναι ανοιχτό.",
    setup_switch_off: "1. Το κανάλι είναι κλειστό. Άνοιξέ το μόνος σου με: {command}",
    setup_package:
      "2. Η βιβλιοθήκη του WhatsApp δεν είναι μέσα σε αυτό το πρόγραμμα. Την εγκαθιστάς εσύ, με το χέρι, στην έκδοση που έχεις ελέγξει (pending-live).",
    setup_pairing:
      "3. Η σύνδεση θέλει το τηλέφωνό σου και έναν κωδικό. Αυτό το πρόγραμμα σταματά εδώ και δεν συνδέει τίποτα. Το κάνεις εσύ, σε χωριστή διεργασία (pending-live).",
    cannot_hear: "Δεν μπορώ ακόμη να ακούσω φωνητικά μηνύματα. Γράψε μου το σε κείμενο.",
    unknown_command:
      "Δεν ξέρω εντολή που να γράφεται έτσι. Το ελεύθερο κείμενο είναι εργασία, και η /βοήθεια δείχνει τις εντολές.",
    command_use: "Γράφεται `{how}`: {what}.",
    screenshot_off:
      "Οι εικόνες της σελίδας του προγράμματος είναι κλειστές. Τις επιτρέπεις στον υπολογιστή: {command}",
    screenshot_sent: "Η εικόνα στάλθηκε στη συνομιλία σου.",
    screenshot_unsure: "Δεν ξέρω αν έφτασε η εικόνα. Αν δεν τη βλέπεις, ζήτησέ την ξανά.",
    screenshot_failed: "Δεν μπόρεσα να βγάλω ή να στείλω την εικόνα. Δοκίμασε /status.",
    screenshot_no_browser:
      "Δεν υπάρχει στον υπολογιστή browser για αυτό. Εκεί, η `gateway whatsapp allow-screenshots` λέει πώς τον βάζεις.",
    screenshot_caption: "Τι κάνει τώρα το harness. Τα ιδιωτικά μέρη είναι κρυμμένα.",
    away_on: "Η λειτουργία απουσίας είναι ανοιχτή έως {until}.",
    away_awake: "Ο υπολογιστής μένει ξύπνιος.",
    away_not_awake:
      "Ο υπολογιστής δεν κρατιέται ξύπνιος, γιατί το πρόγραμμα που το κάνει δεν τρέχει εκεί: όταν κοιμηθεί, η δουλειά περιμένει.",
    away_may_cron: "Στο μεταξύ μπορούν να ξεκινούν οι προγραμματισμένες εργασίες σου.",
    away_no_program:
      "Καμία προγραμματισμένη εργασία δεν ξεκινά, γιατί το συνεχές πρόγραμμα δεν τρέχει: daemon start, στον υπολογιστή.",
    away_may_trials: "Μπορούν να ξεκινούν και οι δοκιμές των δικών του αλλαγών.",
    away_may_nothing: "Στο μεταξύ δεν ξεκινά τίποτα καινούριο.",
    away_no_right: "Δεν δίνει κανένα δικαίωμα: ό,τι θέλει το ναι σου σε περιμένει.",
    away_off: "Η λειτουργία απουσίας είναι κλειστή. Ο υπολογιστής μπορεί πάλι να κοιμηθεί.",
    away_low:
      "Η λειτουργία απουσίας δεν άνοιξε: η μπαταρία έχει {percent} %, και χρειάζεται τουλάχιστον 20 %.",
    away_no_reading:
      "Η λειτουργία απουσίας δεν άνοιξε: η μπαταρία του υπολογιστή δεν μπορεί να διαβαστεί.",
    away_too_old:
      "Αυτό το μήνυμα είναι παλιότερο από τις δέκα ώρες που κρατά η λειτουργία απουσίας, οπότε δεν άνοιξε τίποτα. Στείλ' το ξανά αν τη θέλεις τώρα.",
    away_ended:
      "Η λειτουργία απουσίας έχει τελειώσει από τότε που το έστειλες. Στείλ' το ξανά αν τη θέλεις τώρα.",
    card: "[{id}] {summary}. Απάντησε `approve {id} {code}`, `diff {id}` ή `reject {id} <αιτία>`.",
    card_bare:
      "Ένα ναι ή ένα όχι πρέπει να λέει σε ποια κάρτα απαντά, γι' αυτό δεν αποφασίστηκε τίποτα. Αυτό περιμένει την απάντησή σου:",
    word_not_typed:
      "Ένα ναι ή ένα όχι με φωνή δεν μετράει εδώ, γι' αυτό δεν αποφασίστηκε τίποτα. Γράψε το, σε παρακαλώ.",
    card_unclear:
      "Στην κάρτα απαντάς με τις λέξεις που γράφει, γι' αυτό δεν αποφασίστηκε τίποτα. Ξανά:",
    card_use:
      "Στην κάρτα απαντάς με τις δικές της λέξεις, γι' αυτό δεν αποφασίστηκε τίποτα. Στο [{id}] γράφεις `δες {id}`, `ενέκρινε {id} ΚΩΔΙΚΟΣ` ή `απέρριψε {id} <αιτία>`. Ο κωδικός είναι στην κάρτα του.",
    diff_line: "[{id}] {summary}. Περιμένει έως {expires}.",
    approval_kernel_refused:
      "Αυτή η απάντηση δεν έγινε δεκτή, οπότε δεν εγκρίθηκε τίποτα. Δες την ερώτηση στον υπολογιστή.",
    refused_quote:
      "Μια απάντηση που παραθέτει άλλο μήνυμα δεν γίνεται δεκτή. Στείλε ξανά την εντολή.",
    refused_before_card:
      "Αυτή η απάντηση είναι παλιότερη από την ερώτησή της. Αν έχεις διαβάσει την κάρτα, στείλε την ξανά. Αν ούτε αυτό βοηθήσει, το ρολόι του υπολογιστή είναι λάθος: απάντησε εκεί.",
    refused_code: "Αυτός ο κωδικός δεν είναι της ερώτησης. Κοίταξε την κάρτα και ξαναδοκίμασε.",
    refused_more_words:
      "Μετά τον κωδικό δεν μπαίνει τίποτα, γι' αυτό δεν ήταν ναι και δεν εγκρίθηκε τίποτα: έναν όρο δεν θα τον διάβαζε κανείς. Στείλε μόνο την εντολή της κάρτας για το {id}.",
    refused_code_tries:
      "Ο κωδικός δεν διαβάζεται ως κωδικός εκείνης της ερώτησης: λάθος προσπάθειες μέχρι τώρα: {tries}. Κοίταξε την κάρτα και ξαναδοκίμασε.",
    refused_too_many_codes:
      "Ήρθαν πάρα πολλοί λάθος κωδικοί, γι' αυτό για δεκαπέντε λεπτά δεν μετράει κανένας κωδικός από εδώ. Περίμενε, ή απάντησε στον υπολογιστή.",
    refused_short_only:
      "Ένας κωδικός μόνος του δεν είναι απάντηση. Στείλε όλη την εντολή της κάρτας.",
    refused_unknown: "Δεν υπάρχει ανοιχτή ερώτηση με αυτόν τον αριθμό.",
    refused_closed: "Η ερώτηση αυτή είναι κλειστή: απαντήθηκε, ή έληξε. Ρώτα ξανά στον υπολογιστή.",
    refused_foreign: "Αυτή η ερώτηση είναι για άλλο πρόσωπο ή έργο.",
    unknown_project: "Δεν υπάρχει εδώ έργο με το όνομα {name}.",
    status_line:
      "Συνδέσεις {clients} από {max}, ελεύθερη μνήμη {memory}, φόρτος {load} ανά πυρήνα, ελεύθερος δίσκος {disk}, συνεδρίες {sessions}, μοντέλα που έχουν στηθεί {models}, εγκρίσεις που περιμένουν {approvals}.",
    disk_unknown: "δεν μετράται",
    models_line: "Μοντέλα που έχεις ρυθμίσει: {models}.",
    model_usual: "δουλεύει όταν δεν λες άλλο",
    models_unreadable:
      "Το αρχείο με τα μοντέλα σου δεν διαβάζεται, γι' αυτό δεν ξεκινά καμία εργασία. Στον υπολογιστή, η `{command}` λέει τι έχει.",
    no_models: "Δεν έχει ρυθμιστεί ακόμη μοντέλο.",
    models_speed: "Ταχύτητα το τελευταίο 24ωρο, στην τελευταία κλήση του καθενός: {calls}.",
    models_speed_later: "Οι ταχύτητες διαβάζονται ακόμη. Ρώτα ξανά σε ένα λεπτό.",
    speed: "{speed} tokens το δευτερόλεπτο",
    speed_unknown: "δεν μετρήθηκε",
    ago_now: "μόλις τώρα",
    ago_minute: "πριν από ένα λεπτό",
    ago_minutes: "πριν από {count} λεπτά",
    ago_hour: "πριν από μία ώρα",
    ago_hours: "πριν από {count} ώρες",
    card_at_computer: "[{id}] {summary}. Απάντησε σε αυτό στον υπολογιστή σου: `{command}`.",
    ...CHANGE_WORDS.el,
    review_off: "Οι αλλαγές δεν φαίνονται εδώ: το πρόγραμμα δεν συνδέεται σε αυτές.",
    digest_head: "Άλλαξαν μόνα τους από το τελευταίο πρωί:",
    briefing_head: "Η ενημέρωσή σου για σήμερα:",
    briefing_question: "Περιμένει την απάντησή σου: {kind}.",
    briefing_questions_none: "Τίποτα δεν περιμένει την απάντησή σου.",
    briefing_runs: "Εκτελέσεις από χθες: {ended} τελείωσαν, {failed} από αυτές χωρίς επιτυχία.",
    briefing_runs_least:
      "Εκτελέσεις από χθες: τουλάχιστον {ended} τελείωσαν, τουλάχιστον {failed} από αυτές χωρίς επιτυχία.",
    briefing_runs_none: "Καμία εκτέλεση δεν τελείωσε από χθες.",
    briefing_reminder: "Υπενθύμιση στις {time}: {name}.",
    briefing_reminders_none: "Καμία υπενθύμιση για σήμερα.",
    briefing_notes: "Σημειώσεις που περιμένουν το ναι σου: {count}.",
    briefing_notes_none: "Καμία σημείωση δεν περιμένει το ναι σου.",
    briefing_notes_off: "Σημειώσεις: το πρόγραμμα μνήμης δεν είναι συνδεδεμένο.",
    briefing_more: "και {count} ακόμα",
    briefing_unclear: "Πες μια ώρα, για παράδειγμα: ενημέρωση κάθε μέρα στις 08:00.",
    briefing_offer:
      "Ενημέρωση κάθε μέρα στις {time} ({zone}), με τις κρατημένες ειδοποιήσεις και τις αλλαγές της ημέρας. Πες ναι εδώ για να την κρατήσω.",
    briefing_kept: "Κρατήθηκε: ενημέρωση κάθε μέρα στις {time}.",
    briefing_off: "Η ενημέρωση είναι κλειστή.",
    briefing_off_none: "Δεν υπάρχει ενημέρωση να κλείσει.",
    help_briefing: "καθημερινή ενημέρωση σε μια ώρα, ή κλείσιμο",
    digest_trying: "Σε δοκιμή, χωρίς κάρτα: {ring}, {kind}, {summary}.",
    digest_in_use: "Σε χρήση, αποφασίστηκε μόνο του, χωρίς κάρτα: {ring}, {kind}, {summary}.",
    digest_taken_back: "Πάρθηκε πίσω μόνο του: {ring}, {kind}, {summary}, επειδή {why}.",
    digest_why_choice: "η νέα έκδοση δεν μπορούσε να επιλέξει εκεί όπου μπορούσε η παλιά",
    digest_why_worse: "οι συνομιλίες με αυτήν πήγαν χειρότερα από πριν",
    digest_why_other: "η δοκιμή δεν κράτησε",
    reminder_offer:
      "Κατάλαβα: να σου θυμίσω «{what}». Πότε: {schedule}. Πρώτη φορά: {first}. Ζώνη ώρας: {zone}. {notes} Απάντησε ναι για να μείνει.",
    reminder_unclear:
      "Δεν κατάλαβα την ώρα. Πες την ώρα, για παράδειγμα: θύμισέ μου αύριο στις 9 να …",
    reminder_past: "Αυτή η στιγμή πέρασε. Πες μια μεταγενέστερη ώρα.",
    reminder_kept: "Κρατήθηκε. Πρώτη φορά: {first}.",
    reminder_expired: "Αυτή η απάντηση είναι πολύ παλιά για να κρατηθεί. Ρώτα ξανά.",
    reminder_not_saved: "Η υπενθύμιση δεν κρατήθηκε. Ζήτησέ τη μία φορά ακόμη.",
    reminder_dropped: "Δεν κρατήθηκε.",
    reminders_damaged:
      "Το αρχείο των υπενθυμίσεων ήταν χαλασμένο. Φυλάχτηκε ως {name}, και το κανάλι ξεκινά με κενή λίστα· οι υπενθυμίσεις στον πυρήνα δεν αλλάζουν.",
    reminder_list: "Οι υπενθυμίσεις σου:\n{lines}",
    reminder_list_none: "Δεν έχεις υπενθυμίσεις.",
    reminder_stop_none: "Καμία υπενθύμισή σου δεν ταιριάζει.",
    reminder_stop_which: "Ποια από αυτές; {names}. Πες ένα μέρος του ονόματος.",
    reminder_stopped: "Σταμάτησε: {name}.",
    answer_at_computer:
      "Αυτή η απάντηση δεν γίνεται δεκτή εδώ. Απάντησε στον υπολογιστή σου: `{command}`.",
    approval_allowed:
      "Η απάντησή σου καταγράφηκε. Η εκτέλεση που το ζήτησε ελέγχει ξανά πριν συνεχίσει.",
    approval_rejected: "Απορρίφθηκε, άρα δεν γίνεται. Η εκτέλεση που το ζήτησε το μαθαίνει.",
    refused_owner_only:
      "Αυτό είναι για τον ιδιοκτήτη. Μόνο η δική του συζήτηση μπορεί να απαντήσει σε κάρτα ή να αλλάξει ρύθμιση.",
    answer_failed: "Κάτι πήγε στραβά στον υπολογιστή και ίσως αυτό δεν έγινε. Στείλε το ξανά.",
    alerts_damaged:
      "Το αρχείο των ειδοποιήσεών σου δεν διαβάζεται, γι' αυτό οι ειδοποιήσεις περιμένουν στον υπολογιστή. Στείλε /subscribe <αριθμός> <ημέρες> για να έρχονται ξανά, ή /unsubscribe.",
    pair_question:
      "Να συζευχθεί τώρα το τηλέφωνο; Ξεκινά ένα πρόγραμμα σου σε αυτό το τερματικό, και μετά ζητά τον αριθμό του τηλεφώνου.",
    pair_declined: "Δεν συζεύχθηκε τίποτα.",
    pair_question_qr:
      "Να εμφανιστεί ο κωδικός εδώ, για σάρωση με το τηλέφωνο; Αν όχι, η σύζευξη γίνεται με τον αριθμό του τηλεφώνου.",
    pair_qr_hint:
      "Σάρωσε αυτόν τον κωδικό με το WhatsApp του τηλεφώνου (Συνδεδεμένες συσκευές, μετά Σύνδεση συσκευής). Όταν αλλάξει ο κωδικός, ο νέος παίρνει τη θέση του εδώ.",
    pair_qr_narrow:
      "Το τερματικό είναι στενότερο από τον κωδικό: ο κωδικός θέλει {needed} στήλες και το τερματικό έχει {columns}. Φάρδυνε το παράθυρο, ή σύζευξε με τον αριθμό του τηλεφώνου. Δεν συζεύχθηκε τίποτα.",
    pair_narrow_offer:
      "Το τερματικό είναι πολύ στενό για τον κωδικό. Να συζευχθεί με τον αριθμό του τηλεφώνου;",
    pair_bad_phone:
      "Ο αριθμός τηλεφώνου είναι μόνο ψηφία, με τον κωδικό χώρας, για παράδειγμα 15555550101. Δεν συζεύχθηκε τίποτα.",
    pair_ask_phone: "Ο αριθμός του τηλεφώνου για σύζευξη, με τον κωδικό χώρας, μόνο ψηφία:",
    pair_code:
      "Γράψε αυτόν τον κωδικό στο WhatsApp του τηλεφώνου (Συνδεδεμένες συσκευές, μετά Σύνδεση με αριθμό τηλεφώνου): {code}",
    pair_done:
      "Το τηλέφωνο συζεύχθηκε. Η συνεδρία μένει στον φάκελο του καναλιού, με δικαιώματα μόνο για σένα.",
    pair_timeout:
      "Η σύζευξη κράτησε πολύ, γι' αυτό δεν κρατήθηκε τίποτα. Τρέξε την ξανά όταν είσαι έτοιμος.",
    pair_refused:
      "Το τηλέφωνο δεν συζεύχθηκε: ο λογαριασμός το απέρριψε, γι' αυτό δεν κρατήθηκε τίποτα.",
    pair_interrupted: "Η σύζευξη σταμάτησε, γι' αυτό δεν κρατήθηκε τίποτα.",
    pair_busy:
      "Μια άλλη σύζευξη είναι σε εξέλιξη σε αυτόν τον υπολογιστή, από ένα τερματικό ή από τη σελίδα, γι' αυτό αυτή δεν ξεκίνησε. Σταμάτησε εκείνη εκεί που ξεκίνησε, ή περίμενε: τελειώνει μόνη της, το πολύ σε {most} λεπτά.",
    pair_session_there:
      "Υπάρχει ήδη συνεδρία, γι' αυτό δεν συζεύγνυται ξανά τίποτα. Για νέα σύζευξη, πρώτα απόσυρε τη συσκευή με `gateway whatsapp remove`.",
    pair_library_missing:
      "Η βιβλιοθήκη του WhatsApp δεν είναι εγκατεστημένη, οπότε δεν υπάρχει με τι να γίνει σύζευξη. Εγκατάστησέ τη πρώτα με το χέρι, με: {command}",
    pair_terminal:
      "Η σύζευξη ξεκινά μόνο σε τερματικό, μετά το δικό σου ναι. Τρέξε εκεί το `gateway whatsapp setup`.",
    not_built: "Αυτή η εντολή δεν είναι συνδεδεμένη σε αυτή την έκδοση ακόμη.",
    memory_none: "Δεν υπάρχει τίποτα στη μνήμη αυτού του έργου που να απαντά σε αυτό.",
    memory_found: "Βρέθηκαν:\n{hits}",
    memory_waiting:
      "Αποθηκεύτηκε. Περιμένει την επιβεβαίωσή σου πριν μπορέσει να βρεθεί: \u201c{title}\u201d.",
    memory_refused: "Αυτή η σημείωση δεν κρατιέται.",
    memory_which_project:
      "Για ποιο έργο; Στείλε το ξανά και γράψε μπροστά ένα από αυτά, για παράδειγμα #όνομα /recall …: {names}.",
    memory_no_project: "Δεν υπάρχει ακόμη κανένα έργο εδώ. Άνοιξε πρώτα ένα στον υπολογιστή.",
    voice_off: "Τα ηχητικά μηνύματα είναι κλειστά, γράψε το μήνυμά σου.",
    voice_long: "Αυτό το ηχητικό είναι πολύ μεγάλο: στείλε ένα μικρότερο ή γράψε το.",
    voice_failed: "Δεν μπόρεσα να ακούσω αυτό το ηχητικό, γράψε το μήνυμα.",
    voice_sound_not_sent:
      "Ο ήχος δεν στέλνεται σε αυτή την έκδοση: οι απαντήσεις έρχονται ως κείμενο.",
    task_not_begun:
      "Η εργασία δεν έχει ξεκινήσει: δεν την έχει πάρει ακόμη κανένας εκτελεστής, οπότε το έργο σου δεν έχει αλλάξει. Στείλε ξανά το ίδιο μήνυμα σε λίγο για να μάθεις πώς πήγε.",
    task_waits:
      "Αυτό περιμένει τη σειρά του: ένα προηγούμενο μήνυμα αυτής της συνομιλίας είναι ακόμη σε δουλειά. Κρατήθηκε, και η απάντησή του θα έρθει εδώ.",
    task_waits_for_you: "Η προηγούμενη δουλειά περιμένει πρώτα τη δική σου απάντηση:",
    task_done: "Έγινε. Η δουλειά είναι στον δικό της κλάδο, και το έργο σου δεν άλλαξε.",
    task_done_plain: "Έγινε.",
    task_done_same: "Έγινε. Κανένα αρχείο δεν άλλαξε.",
    task_stopped: "Η εργασία δεν τελείωσε: {why}. Το έργο σου δεν άλλαξε.",
    task_why_failed: "απέτυχε",
    task_why_cancelled: "τη σταμάτησαν",
    task_why_undone: "μια ερώτηση έμεινε χωρίς «ναι»",
    task_why_budget: "χρησιμοποίησε όλο το όριό της",
    task_why_other: "δες την στον υπολογιστή",
    question_step: "ένα βήμα μιας εργασίας",
    question_merge: "η συγχώνευση μιας εργασίας",
    question_outside: "κάτι που φεύγει από τον υπολογιστή",
    question_screenshot: "ένα στιγμιότυπο οθόνης",
    question_change: "μια αλλαγή του ίδιου του προγράμματος",
    question_other: "μια ερώτηση στον υπολογιστή",
    task_checks: "Έλεγχοι: {passed} πέρασαν, {failed} απέτυχαν, {missing} δεν έτρεξαν.",
    task_no_checks: "Έλεγχοι: κανένας, γιατί το έργο δεν έχει εντολή ελέγχου.",
    task_branch: "Κλάδος {branch}: αλλαγμένα αρχεία: {files}, γραμμές: +{added} -{removed}.",
    task_no_branch: "Δεν έγινε αντίγραφο του έργου, άρα τίποτα δεν άλλαξε.",
    task_diff: "Μέρος της αλλαγής:",
    task_review: "Δες το εδώ, σε αυτόν τον υπολογιστή: {reference}",
    task_forwarded:
      "Αυτό είναι προωθημένο μήνυμα, λόγια άλλου: γράψε με δικά σου λόγια τι να γίνει με αυτό.",
    alerts_briefing: "Τέλος οι ήσυχες ώρες. Αυτά τα {count} μηνύματα κρατήθηκαν:",
    subscribe_off:
      "Ο ιδιοκτήτης δεν έχει ρυθμίσει ειδοποιήσεις για άλλους αριθμούς, άρα δεν γίνεται καμία συνδρομή.",
    subscribe_destination:
      "Αυτός ο αριθμός δεν είναι από αυτούς που έχει επιτρέψει ο ιδιοκτήτης για ειδοποιήσεις. Όσοι επιτρέπονται είναι γραμμένοι στον υπολογιστή, στο gateways/whatsapp/owner.json, στο subscriptions.destinations. Οι δικές σου υπενθυμίσεις και η ενημέρωσή σου δεν το χρειάζονται: έρχονται σε αυτό το chat.",
    subscribe_days: "Γράψε από 1 έως {max} μέρες, για παράδειγμα /subscribe 15555550101 2.",
    subscribe_done: "Οι ειδοποιήσεις πηγαίνουν στο {destination} έως {until}.",
    unsubscribe_done:
      "Οι ειδοποιήσεις σταμάτησαν. Όσα ζήτησες εδώ ο ίδιος, μια υπενθύμιση ή η ενημέρωση, έρχονται ακόμα.",
    help_title: "Εντολές. Κάθε μία έχει αγγλικό και ελληνικό όνομα, και δουλεύουν και τα δύο:",
    help_help: "αυτή η λίστα",
    help_status: "ο υπολογιστής: συνδέσεις, μνήμη, δίσκος και εκκρεμείς ερωτήσεις",
    help_models:
      "τα μοντέλα που έχουν ρυθμιστεί, με την κατάσταση όσων μετρήθηκαν, και πόσο γρήγορο ήταν το καθένα στην τελευταία κλήση του",
    help_away: "κρατά τον υπολογιστή ξύπνιο για δέκα ώρες όσο λείπεις, ή το σταματά",
    help_screenshot: "εικόνα της σελίδας του προγράμματος, αν την επέτρεψες στον υπολογιστή",
    help_subscribe:
      "οι ειδοποιήσεις πάνε σε αριθμό που έχει επιτρέψει ο ιδιοκτήτης, για μερικές μέρες",
    help_unsubscribe: "οι ειδοποιήσεις σταματούν",
    help_recall: "τι έχει η μνήμη του έργου για αυτές τις λέξεις",
    help_remember: "μια σημείωση για τη μνήμη του έργου, που βρίσκεται μετά το ναι σου",
    help_voice:
      "πώς έρχονται οι απαντήσεις: πάντα κείμενο, πάντα ήχος, ή ήχος μόνο σε ηχητικό μήνυμα (auto)",
    help_other:
      "Άλλες εντολές: δες SIS-n, ενέκρινε SIS-n ΚΩΔΙΚΟΣ, απέρριψε SIS-n αιτία, αναίρεσε SIS-n. Ό,τι άλλο είναι εργασία.",
  },
} as const;

export type WordKey = keyof typeof WORDS.en;

const BLANK = /\{(\w+)\}/g;

/** The sentence in one language, with its blanks filled. A blank that is not given is refused. */
export function say(
  key: WordKey,
  language: Language,
  values: Readonly<Record<string, string>> = {},
): string {
  if (language === "both") return `${say(key, "el", values)}\n${say(key, "en", values)}`;
  const text = WORDS[language][key];
  return text.replace(BLANK, (_, name: string) => {
    const value = values[name];
    if (value === undefined)
      throw new Error(`ERR_WORDS: the sentence ${key} needs ${name} and has none`);
    return value;
  });
}

/** Greek when the text has Greek letters, English when it has Latin letters only, and both when it has no letters. */
export function languageOf(text: string): Exclude<Language, "both"> | "both" {
  if (/\p{Script=Greek}/u.test(text)) return "el";
  if (/\p{L}/u.test(text)) return "en";
  return "both";
}
