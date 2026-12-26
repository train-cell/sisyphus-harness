/**
 * The sentences about the changes of the harness itself: their cards, the answers to them, and taking one back (plan §13 function 3, D67). They
 * are a part of the one table in `words.ts`, with the same rules: both languages have the same keys and the same blanks.
 */

export const CHANGE_WORDS = {
  en: {
    change_head: "[{id}] {ring}, {kind}",
    fact_cost: "cost {usd}",
    fact_cost_not: "cost not measured",
    fact_saving: "saving in 30 days {usd}",
    fact_saving_not: "saving in 30 days not measured",
    fact_regression_ok: "regression suite OK",
    fact_regression_failed: "regression suite FAILED",
    fact_regression_not: "regression suite not measured",
    fact_regression_not_needed: "regression suite not needed for this change",
    fact_critic: "Critic {verdict}",
    fact_critic_not: "Critic not measured",
    change_at_computer_card: "Lines: `diff {id}`. Yes or no is said at your computer: `{command}`.",
    change_owner_merges:
      "The owner merges this change at the computer: `{command}`. The phone never merges it.",
    change_diff_head: "The lines of [{id}]:",
    change_not_shown:
      "The lines of [{id}] are not shown here ({why}). Look at them at your computer: `{command}`.",
    why_too_big: "they are too big",
    why_not_text: "they are not text",
    why_secret: "a file names a secret",
    change_gone: "[{id}] is no longer waiting: there is nothing to answer.",
    change_changed: "[{id}] has changed since its card. Wait for its new card.",
    change_closed: "[{id}] is already decided. Nothing is changed here.",
    change_code_wrong: "The code is not the one of [{id}]. Check the card and try again.",
    change_reason_needed: "Say the reason: `reject {id} <reason>`.",
    change_owner_merges_reply:
      "[{id}] is a change of the core: the owner merges it at the computer. The phone never merges it.",
    change_at_computer: "The phone cannot decide [{id}]. Say it at your computer: `{command}`.",
    rollback_at_computer:
      "A rollback is decided at your computer. Find the change of {artifact} in `{history}`, then take it back with `{command}`.",
    change_answer_card:
      "Read the lines first: `diff {id}`. Then answer with `approve {id} {code}` or `reject {id} <reason>`.",
    change_rights_card:
      "Lines: `diff {id}`. It asks for new rights, so a yes is said only at your computer: `{command}`.",
    change_refused_card:
      "Lines: `diff {id}`. The computer lets nobody say yes to it from here. Look at it there: `{command}`.",
    change_no_here: "A no can be said here: `reject {id} <reason>`.",
    change_new_card: "This card takes the place of [{old}].",
    change_old_card:
      "[{id}] is an old card of this change, and its code counts no more. Answer the new one, [{newer}].",
    change_lines_first:
      "Nothing is approved yet: a yes counts only when all lines have come to this chat before it. Here they are. When you have read them, send the same answer again.",
    change_approved:
      "Approved: [{id}]. It is watched first and then tried, and it comes into use when that goes well. To take it back: `rollback {id}`.",
    change_rejected: "Refused: [{id}]. It does not come into use, and your reason is kept with it.",
    change_question_over:
      "The question of [{id}] is over, so nothing was decided. While the change waits and WhatsApp may decide it, a new card comes here with a new code.",
    change_no_right:
      "WhatsApp may not decide [{id}] for you, so nothing was done. Say it at your computer: `{command}`.",
    change_too_old:
      "The part has changed since [{id}] was made, so a yes to it does not count and nothing was done. Look at it at your computer: `{command}`.",
    change_rights:
      "[{id}] asks for new rights, so a yes is said only at your computer: `{command}`. Nothing was done here.",
    change_switched_off:
      "You have switched off that the harness changes itself, so nothing was done with [{id}]. Switch it on at your computer first. A no is taken also now.",
    change_damaged:
      "A record or a file of [{id}] is damaged, so nothing was done. Look at it at your computer: `{command}`.",
    change_no_room:
      "The disk of the computer is full, so nothing was done with [{id}]. Make room there, then send it again.",
    change_busy:
      "The computer is at work on the same part, so nothing was done with [{id}]. Send it again in a minute.",
    change_reason_refused:
      "This reason cannot be kept. Say it again in other words, and not longer than a message: `reject {id} <reason>`.",
    change_not_taken:
      "The computer did not take this answer about [{id}], so nothing was done. Say it there: `{command}`.",
    why_hidden: "a line has signs that nobody can see here",
    why_program: "a file begins or stops being a program",
    undo_ask: "Take this change back? {ring}, {kind}, {part}, [{id}]: “{what}”",
    undo_later: "These later changes of the same part go back with it:",
    undo_say_yes:
      "Say yes in this chat within ten minutes, and it is done. Before that nothing is taken back.",
    undo_again:
      "That yes was not counted: its question had not come to this chat yet, something else was sent after it, or more goes back with it now. Here is the question once more.",
    undo_done: "Taken back: [{id}]. From the next answer on nobody works with it.",
    undo_dropped: "Good. Nothing is taken back.",
    undo_late:
      "Your answer came more than ten minutes after its question, so nothing was taken back. Send `rollback {id}` again.",
    undo_none:
      "I know no change “{typed}”. Name a card, as in `rollback SIS-7`, or a change from `{history}` at your computer.",
    undo_many: "More than one change begins with “{typed}”. Give more of its number.",
    undo_over: "[{id}] is not in use: it was refused or taken back before. Nothing is changed.",
    undo_waits:
      "[{id}] still waits for your answer, so there is nothing to take back. Say no to its card: `reject SIS-7 <reason>`, with the number of the card.",
    undo_at_computer:
      "[{id}] can be taken back only at your computer: `{command}`. Nothing was done here.",
    undo_busy:
      "The computer is at work on the same part, so nothing was taken back. Send `rollback {id}` again in a minute.",
    undo_edited:
      "Somebody has edited the files of [{id}], and taking it back would write over them. Nothing was done. Decide it at your computer: `{command}`.",
  },
  el: {
    change_head: "[{id}] {ring}, {kind}",
    fact_cost: "κόστος {usd}",
    fact_cost_not: "κόστος δεν έχει μετρηθεί",
    fact_saving: "εξοικονόμηση σε 30 ημέρες {usd}",
    fact_saving_not: "εξοικονόμηση σε 30 ημέρες δεν έχει μετρηθεί",
    fact_regression_ok: "σουίτα παλινδρόμησης ΟΚ",
    fact_regression_failed: "σουίτα παλινδρόμησης ΑΠΕΤΥΧΕ",
    fact_regression_not: "σουίτα παλινδρόμησης δεν έχει μετρηθεί",
    fact_regression_not_needed: "σουίτα παλινδρόμησης δεν χρειάζεται για αυτή την αλλαγή",
    fact_critic: "Κριτής {verdict}",
    fact_critic_not: "Κριτής δεν έχει μετρηθεί",
    change_at_computer_card:
      "Οι γραμμές: `diff {id}`. Το ναι ή το όχι λέγεται στον υπολογιστή σου: `{command}`.",
    change_owner_merges:
      "Ο ιδιοκτήτης συγχωνεύει αυτή την αλλαγή στον υπολογιστή: `{command}`. Το τηλέφωνο δεν τη συγχωνεύει ποτέ.",
    change_diff_head: "Οι γραμμές του [{id}]:",
    change_not_shown:
      "Οι γραμμές του [{id}] δεν φαίνονται εδώ ({why}). Δες τις στον υπολογιστή σου: `{command}`.",
    why_too_big: "είναι πολύ μεγάλες",
    why_not_text: "δεν είναι κείμενο",
    why_secret: "ένα αρχείο δηλώνει μυστικό",
    change_gone: "Το [{id}] δεν περιμένει πια: δεν υπάρχει τι να απαντηθεί.",
    change_changed: "Το [{id}] έχει αλλάξει από την κάρτα του. Περίμενε τη νέα του κάρτα.",
    change_closed: "Το [{id}] έχει ήδη αποφασιστεί. Δεν αλλάζει τίποτα εδώ.",
    change_code_wrong: "Ο κωδικός δεν είναι του [{id}]. Κοίταξε την κάρτα και ξαναδοκίμασε.",
    change_reason_needed: "Γράψε την αιτία: `reject {id} <αιτία>`.",
    change_owner_merges_reply:
      "Το [{id}] είναι αλλαγή του πυρήνα: τη συγχωνεύει ο ιδιοκτήτης στον υπολογιστή. Το τηλέφωνο δεν τη συγχωνεύει ποτέ.",
    change_at_computer:
      "Το τηλέφωνο δεν αποφασίζει για το [{id}]. Πες το στον υπολογιστή σου: `{command}`.",
    rollback_at_computer:
      "Η επαναφορά αποφασίζεται στον υπολογιστή σου. Βρες την αλλαγή του {artifact} στο `{history}` και πάρ' την πίσω με `{command}`.",
    change_answer_card:
      "Διάβασε πρώτα τις γραμμές: `diff {id}`. Μετά απάντησε με `approve {id} {code}` ή `reject {id} <αιτία>`.",
    change_rights_card:
      "Οι γραμμές: `diff {id}`. Ζητά νέα δικαιώματα, γι' αυτό το ναι λέγεται μόνο στον υπολογιστή σου: `{command}`.",
    change_refused_card:
      "Οι γραμμές: `diff {id}`. Ο υπολογιστής δεν δέχεται ναι γι' αυτήν από εδώ. Δες την εκεί: `{command}`.",
    change_no_here: "Το όχι λέγεται και από εδώ: `reject {id} <αιτία>`.",
    change_new_card: "Αυτή η κάρτα παίρνει τη θέση της [{old}].",
    change_old_card:
      "Η [{id}] είναι παλιά κάρτα αυτής της αλλαγής και ο κωδικός της δεν ισχύει πια. Απάντησε στη νέα, τη [{newer}].",
    change_lines_first:
      "Δεν εγκρίθηκε τίποτα ακόμα: το ναι μετράει μόνο όταν έχουν έρθει πριν από αυτό όλες οι γραμμές σε αυτή τη συζήτηση. Εδώ είναι. Όταν τις διαβάσεις, στείλε ξανά την ίδια απάντηση.",
    change_approved:
      "Εγκρίθηκε: [{id}]. Πρώτα παρακολουθείται και μετά δοκιμάζεται, και αν πάει καλά μπαίνει σε χρήση. Για να την πάρεις πίσω: `rollback {id}`.",
    change_rejected:
      "Απορρίφθηκε: [{id}]. Δεν μπαίνει σε χρήση, και η αιτία σου μένει γραμμένη μαζί της.",
    change_question_over:
      "Η ερώτηση για το [{id}] έκλεισε, οπότε δεν αποφασίστηκε τίποτα. Όσο η αλλαγή περιμένει και το WhatsApp μπορεί να την αποφασίσει, έρχεται εδώ νέα κάρτα με νέο κωδικό.",
    change_no_right:
      "Το WhatsApp δεν επιτρέπεται να αποφασίσει για σένα το [{id}], οπότε δεν έγινε τίποτα. Πες το στον υπολογιστή σου: `{command}`.",
    change_too_old:
      "Αυτό το μέρος άλλαξε από τότε που φτιάχτηκε το [{id}], οπότε το ναι δεν μετράει και δεν έγινε τίποτα. Δες το στον υπολογιστή σου: `{command}`.",
    change_rights:
      "Το [{id}] ζητά νέα δικαιώματα, γι' αυτό το ναι λέγεται μόνο στον υπολογιστή σου: `{command}`. Εδώ δεν έγινε τίποτα.",
    change_switched_off:
      "Έχεις κλείσει το να αλλάζει το πρόγραμμα μόνο του, οπότε δεν έγινε τίποτα με το [{id}]. Άνοιξέ το πρώτα στον υπολογιστή σου. Ένα όχι γίνεται δεκτό και τώρα.",
    change_damaged:
      "Μια εγγραφή ή ένα αρχείο του [{id}] είναι χαλασμένο, οπότε δεν έγινε τίποτα. Δες το στον υπολογιστή σου: `{command}`.",
    change_no_room:
      "Ο δίσκος του υπολογιστή είναι γεμάτος, οπότε δεν έγινε τίποτα με το [{id}]. Κάνε χώρο εκεί και στείλε το ξανά.",
    change_busy:
      "Ο υπολογιστής δουλεύει στο ίδιο μέρος, οπότε δεν έγινε τίποτα με το [{id}]. Στείλε το ξανά σε ένα λεπτό.",
    change_reason_refused:
      "Αυτή η αιτία δεν μπορεί να γραφτεί. Πες τη με άλλα λόγια, όχι πιο μακριά από ένα μήνυμα: `reject {id} <αιτία>`.",
    change_not_taken:
      "Ο υπολογιστής δεν δέχτηκε αυτή την απάντηση για το [{id}], οπότε δεν έγινε τίποτα. Πες το εκεί: `{command}`.",
    why_hidden: "μια γραμμή έχει σημάδια που δεν φαίνονται εδώ",
    why_program: "ένα αρχείο γίνεται πρόγραμμα ή παύει να είναι",
    undo_ask: "Να πάρω πίσω αυτή την αλλαγή; {ring}, {kind}, {part}, [{id}]: «{what}»",
    undo_later: "Μαζί της φεύγουν και αυτές οι νεότερες αλλαγές του ίδιου μέρους:",
    undo_say_yes:
      "Πες ναι σε αυτή τη συζήτηση μέσα σε δέκα λεπτά, και γίνεται. Πριν από αυτό δεν αλλάζει τίποτα.",
    undo_again:
      "Αυτό το ναι δεν μέτρησε: η ερώτησή του δεν είχε έρθει ακόμα εδώ, στάλθηκε κάτι άλλο μετά από αυτήν, ή φεύγουν τώρα περισσότερα μαζί της. Να η ερώτηση ξανά.",
    undo_done: "Πάρθηκε πίσω: [{id}]. Από την επόμενη απάντηση δεν δουλεύει κανείς με αυτήν.",
    undo_dropped: "Εντάξει. Δεν παίρνω τίποτα πίσω.",
    undo_late:
      "Η απάντησή σου ήρθε πάνω από δέκα λεπτά μετά την ερώτηση, οπότε δεν πάρθηκε τίποτα πίσω. Στείλε ξανά `rollback {id}`.",
    undo_none:
      "Δεν ξέρω αλλαγή «{typed}». Πες μια κάρτα, όπως `rollback SIS-7`, ή μια αλλαγή από το `{history}` στον υπολογιστή σου.",
    undo_many: "Περισσότερες από μία αλλαγές αρχίζουν με «{typed}». Δώσε περισσότερα ψηφία.",
    undo_over:
      "Το [{id}] δεν είναι σε χρήση: απορρίφθηκε ή πάρθηκε πίσω πιο πριν. Δεν αλλάζει τίποτα.",
    undo_waits:
      "Το [{id}] περιμένει ακόμα την απάντησή σου, οπότε δεν υπάρχει τι να παρθεί πίσω. Πες όχι στην κάρτα του: `reject SIS-7 <αιτία>`, με τον αριθμό της κάρτας.",
    undo_at_computer:
      "Το [{id}] παίρνεται πίσω μόνο στον υπολογιστή σου: `{command}`. Εδώ δεν έγινε τίποτα.",
    undo_busy:
      "Ο υπολογιστής δουλεύει στο ίδιο μέρος, οπότε δεν πάρθηκε τίποτα πίσω. Στείλε ξανά `rollback {id}` σε ένα λεπτό.",
    undo_edited:
      "Κάποιος άλλαξε με το χέρι τα αρχεία του [{id}], και η επαναφορά θα έγραφε από πάνω. Δεν έγινε τίποτα. Αποφάσισέ το στον υπολογιστή σου: `{command}`.",
  },
} as const;
