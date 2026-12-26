"""What the growth says to a person, in English and in Greek (decision D40): the language of the
case, or of the words that the person wrote. The codes beside the texts are for programs."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Final

from harness_evolve.propose.operators import Say

# ---------- in the pack ----------

PURPOSE: Final[Say] = ("New tools ({names}): {says}", "Νέα εργαλεία ({names}): {says}")
README: Final[Say] = (
    "# Tools: {names}\n\nThe harness has grown them, because they were missing.\n\n{lines}",
    "# Εργαλεία: {names}\n\nΤα έφτιαξε το πρόγραμμα, επειδή έλειπαν.\n\n{lines}",
)
TEST: Final[Say] = (
    "The README names every tool",
    "Το README ονομάζει κάθε εργαλείο",
)
UNINSTALL: Final[tuple[Say, ...]] = (
    ("Turn it off: plugin off, and no run gets the tools any more",
     "Κλείσε το: plugin off, και καμία εργασία δεν παίρνει πια τα εργαλεία"),
    ("Nothing else has to be put back: it writes no file",
     "Τίποτε άλλο δεν χρειάζεται: δεν γράφει κανένα αρχείο"),
)  # fmt: skip

# ---------- in the contract ----------

# A wish of the owner is told as a wish. Their words are private, so they never stand here.
MISSING: Final[Say] = (
    "In {independent} independent tasks of the last 30 days a tool was missing: {at}.",
    "Σε {independent} ανεξάρτητες δουλειές των τελευταίων 30 ημερών έλειπε ένα εργαλείο: {at}.",
)
ASKED: Final[Say] = (
    "The owner asked for a tool that the program does not have.",
    "Ο κάτοχος ζήτησε ένα εργαλείο που το πρόγραμμα δεν έχει.",
)
# All that the owner has to know before a yes. Our words come first, whatever the model says of its
# tool: `evolve approve` shows 400 letters, and with the longest names ours still stand in them.
WHAT: Final[Say] = (
    "New tools: {names}. They may only run their own program in the sandbox, which sees none of "
    "your files and has no network. They cost a task that loads them about {tokens} tokens. The "
    "model that wrote them also wrote the examples that they are tried with, so look at those. It "
    "says: {says}.",
    "Νέα εργαλεία: {names}. Το μόνο που τους επιτρέπεται είναι να τρέχουν το πρόγραμμά τους στο "
    "sandbox. Δεν βλέπει κανένα αρχείο σου και δεν έχει δίκτυο. Κοστίζουν περίπου {tokens} tokens "
    "σε μια εργασία που τα φορτώνει. Το ίδιο μοντέλο έγραψε και τα παραδείγματα της δοκιμής τους, "
    "οπότε δες τα. Λέει: {says}.",
)
OUTCOME: Final[Say] = (
    "{tool} gives the right answer to its case {case}",
    "το {tool} δίνει τη σωστή απάντηση στην περίπτωσή του {case}",
)

# ---------- the steps ----------

FOUND: Final[Say] = (
    "looked: {name} may do it already",
    "κοίταξα: ίσως το κάνει ήδη το {name}",
)
LOOKED: Final[Say] = (
    "looked: the program has nothing that does it",
    "κοίταξα: το πρόγραμμα δεν έχει κάτι που να το κάνει",
)
NEAREST: Final[Say] = (
    "looked: the program has nothing that does it. The nearest is {name}: {reason}",
    "κοίταξα: το πρόγραμμα δεν έχει κάτι που να το κάνει. Το πιο κοντινό είναι το {name}: {reason}",
)
ASKING: Final[Say] = (
    "asking {model} to write it. This can take some minutes",
    "ζητώ από το {model} να το γράψει. Μπορεί να πάρει μερικά λεπτά",
)
ANSWERED: Final[Say] = (
    "it wrote: {names}, with {positive} examples. There are {negative} wrong inputs that have to "
    "be refused, and {ours} of them are ours",
    "έγραψε: {names}, με {positive} παραδείγματα. Οι λάθος είσοδοι που πρέπει να απορριφθούν "
    "είναι {negative}, και τις {ours} τις προσθέσαμε εμείς",
)
CHECKING: Final[Say] = (
    "stored as {candidate}, not in use. Now every case is tried in the sandbox",
    "αποθηκεύτηκε ως {candidate}, χωρίς να είναι σε χρήση. Τώρα δοκιμάζεται κάθε περίπτωση, "
    "κλεισμένη στο sandbox",
)
CHECKED: Final[Say] = (
    "checked: {refused} of {total} wrong inputs were refused, and {passed} of {checks} checks "
    "passed",
    "ελέγχθηκε: απορρίφθηκαν {refused} από τις {total} λάθος εισόδους, και πέρασαν {passed} από "
    "τους {checks} ελέγχους",
)
GOES_ON: Final[Say] = (
    "it was written before ({candidate}), so no model is asked again",
    "έχει ήδη γραφτεί ({candidate}), οπότε δεν ρωτιέται ξανά κανένα μοντέλο",
)

# ---------- what is there already ----------

# By the kind of the thing and by what the person can do with it.
IS_THERE: Final[Mapping[tuple[str, str], Say]] = {
    ("tool", "use"): (
        "every run has the tool {name} for this. Ask for the work in your own words",
        "κάθε εργασία έχει γι' αυτό το εργαλείο {name}. Ζήτησε τη δουλειά με δικά σου λόγια",
    ),
    ("skill", "use"): (
        "there is a skill for this: {name}. A task that it fits gets it",
        "υπάρχει skill γι' αυτό: {name}. Το παίρνει η εργασία όπου ταιριάζει",
    ),
    ("plugin", "use"): (
        "the tool {name} is in use, and it says: {summary}",
        "το εργαλείο {name} είναι ήδη σε χρήση, και λέει: {summary}",
    ),
    ("plugin", "turn_on"): (
        "you have turned off a plugin with the tool {name}, which says: {summary}",
        "έχεις κλείσει ένα πρόσθετο με το εργαλείο {name}, που λέει: {summary}",
    ),
    ("plugin", "restore"): (
        "a plugin with the tool {name} was put away because nobody used it. It says: {summary}",
        "ένα πρόσθετο με το εργαλείο {name} αρχειοθετήθηκε, επειδή δεν το χρησιμοποιούσε κανείς. "
        "Λέει: {summary}",
    ),
    ("flag", "use"): (
        "the program does this already: {name} is switched on. It says: {summary}",
        "το πρόγραμμα το κάνει ήδη: το {name} είναι ανοιχτό. Λέει: {summary}",
    ),
    ("flag", "switch_on"): (
        "the program can do this, and it is switched off: {name}. It says: {summary}",
        "το πρόγραμμα το κάνει, αλλά είναι κλειστό: {name}. Λέει: {summary}",
    ),
    ("command", "explain"): (
        "there is a command for this: {name}. It says: {summary}",
        "υπάρχει εντολή γι' αυτό: {name}. Λέει: {summary}",
    ),
    ("guide", "explain"): (
        "a guide is about this: docs/guides/{name}",
        "υπάρχει οδηγός γι' αυτό: docs/guides/{name}",
    ),
}
SAYS: Final[Say] = ("it says {covered}", "λέει {covered}")
SAYS_BUT: Final[Say] = (
    "it says {covered}, but not {missing}",
    "λέει {covered}, αλλά όχι {missing}",
)
ANOTHER: Final[Say] = (
    "another thing of the program answers it too",
    "το απαντά ήδη κάτι άλλο του προγράμματος",
)

# ---------- why nothing grew ----------

OFF_FILE: Final[Say] = (
    "new parts are switched off, because the file of the switch cannot be read ({fault}). `doctor` "
    "says what helps",
    "τα νέα κομμάτια είναι κλειστά, γιατί το αρχείο του διακόπτη δεν διαβάζεται ({fault}). Το "
    "`doctor` λέει τι βοηθά",
)
OFF: Final[Say] = (
    "new parts are switched off. `evolve on` switches them on",
    "τα νέα κομμάτια είναι κλειστά. Ανοίγουν με `evolve on`",
)
PROPOSE_OFF: Final[Say] = (
    "the switch evolve.propose is off, so nothing new is proposed. `evolve on` switches it on",
    "ο διακόπτης evolve.propose είναι κλειστός, οπότε δεν προτείνεται τίποτα νέο. Ανοίγει με "
    "`evolve on`",
)
PROTECTED: Final[Say] = (
    "this is about a part of the program itself ({named}). Only a person changes that, and no tool "
    "is made for it",
    "αυτό αφορά ένα κομμάτι του ίδιου του προγράμματος ({named}). Το αλλάζει μόνο άνθρωπος, και "
    "δεν φτιάχνεται εργαλείο γι' αυτό",
)
PRIVATE: Final[Say] = (
    "your words have something private in them ({found}), and they would go to a model. Say it "
    "without that",
    "τα λόγια σου έχουν κάτι ιδιωτικό ({found}), και θα πήγαιναν σε ένα μοντέλο. Πες το χωρίς αυτό",
)
# The kinds of `harness_memory.distill.clean`, for a person who reads Greek.
PRIVATE_KINDS: Final[Mapping[str, str]] = {
    "a home folder": "ένας προσωπικός φάκελος",
    "a mail address": "μια διεύθυνση email",
    "a secret": "ένα μυστικό",
    "a secret with its name": "ένα μυστικό με το όνομά του",
    "a phone number": "ένας αριθμός τηλεφώνου",
    "a conversation": "μια συνομιλία",
}
LANGUAGE: Final[Say] = (
    "the program has no support for {name} yet. A tool cannot close that: it takes a change of the "
    "program itself",
    "το πρόγραμμα δεν υποστηρίζει ακόμη {name}. Αυτό δεν το λύνει ένα εργαλείο: χρειάζεται αλλαγή "
    "στο ίδιο το πρόγραμμα",
)
NO_GAP: Final[Say] = (
    "no tool was missing twice in the last 30 days, so there is nothing to make. Say what you need "
    "in your own words",
    "κανένα εργαλείο δεν έλειψε δύο φορές τις τελευταίες 30 ημέρες, οπότε δεν υπάρχει κάτι να "
    "φτιαχτεί. Πες με δικά σου λόγια τι χρειάζεσαι",
)
OBSERVER_OFF: Final[Say] = (
    "the switch evolve.observe is off, so nobody has looked at what was missing. `evolve on` "
    "switches it on. Or say what you need in your own words",
    "ο διακόπτης evolve.observe είναι κλειστός, οπότε κανείς δεν έχει δει τι έλειπε. Ανοίγει με "
    "`evolve on`. Ή πες με δικά σου λόγια τι χρειάζεσαι",
)
REPEATED: Final[Say] = (
    "no tool is missing, but you have done the same work {times} times by hand: “{goal}”. For that "
    "a skill is enough, which keeps the steps, and it needs no new tool",
    "δεν λείπει εργαλείο, αλλά έχεις κάνει {times} φορές την ίδια δουλειά με το χέρι: «{goal}». "
    "Γι' αυτό αρκεί ένα skill, που κρατά τα βήματα, και δεν χρειάζεται νέο εργαλείο",
)
WAITS: Final[Say] = (
    "it is made already and has gone further: {candidate}",
    "έχει ήδη φτιαχτεί και έχει προχωρήσει: {candidate}",
)
LEVEL: Final[Say] = (
    "{model} may not write a tool yet, and no model was asked. A model has to show first that it "
    "can do large changes. `bench model PROVIDER/MODEL` measures that",
    "το {model} δεν μπορεί ακόμη να γράψει εργαλείο, και δεν ρωτήθηκε κανένα μοντέλο. Ένα μοντέλο "
    "πρέπει πρώτα να δείξει ότι κάνει μεγάλες αλλαγές. Αυτό το μετράει το "
    "`bench model PROVIDER/MODEL`",
)
NO_PRICE: Final[Say] = (
    "nothing may cost money now, and nobody knows what an answer of {model} costs. The file of "
    "--writer says it with most_usd: 0 for a model on this computer",
    "τώρα τίποτα δεν επιτρέπεται να κοστίσει χρήματα, και κανείς δεν ξέρει πόσο κοστίζει μια "
    "απάντηση του {model}. Το λέει το most_usd στο αρχείο του --writer: 0 για ένα μοντέλο σε "
    "αυτόν τον υπολογιστή",
)
COOLDOWN: Final[Say] = (
    "an attempt at this tool did not work out in the last 24 hours. It can be tried again 24 hours "
    "after that one began",
    "μια προσπάθεια γι' αυτό το εργαλείο δεν πέτυχε τις τελευταίες 24 ώρες. Γίνεται ξανά 24 ώρες "
    "μετά την αρχή εκείνης",
)
UNFIT: Final[Say] = (
    "what the model wrote cannot be used: {why}. This tool can be tried again in 24 hours",
    "αυτό που έγραψε το μοντέλο δεν μπορεί να χρησιμοποιηθεί: {why}. Το εργαλείο αυτό μπορεί να "
    "δοκιμαστεί ξανά σε 24 ώρες",
)
NOT_STARTED: Final[Say] = (
    "the program of the model did not start, so nothing was written: {why}. This tool can be tried "
    "again in 24 hours",
    "το πρόγραμμα του μοντέλου δεν ξεκίνησε, οπότε δεν γράφτηκε τίποτα: {why}. Το εργαλείο αυτό "
    "μπορεί να δοκιμαστεί ξανά σε 24 ώρες",
)
REFUSED: Final[Say] = (
    "the program does not take what the model wrote: {why}. This tool can be tried again in 24 "
    "hours",
    "το πρόγραμμα δεν δέχεται αυτό που έγραψε το μοντέλο: {why}. Το εργαλείο αυτό μπορεί να "
    "δοκιμαστεί ξανά σε 24 ώρες",
)
FAILED: Final[Say] = (
    "the tool did not pass its checks, so it was thrown away: {why}. It can be tried again in 24 "
    "hours",
    "το εργαλείο δεν πέρασε τους ελέγχους και πετάχτηκε: {why}. Μπορεί να δοκιμαστεί ξανά σε 24 "
    "ώρες",
)
LATER: Final[Say] = (
    "the tool is written, and it cannot be checked at this moment ({why}). The same command goes "
    "on from there",
    "το εργαλείο γράφτηκε, αλλά δεν μπορεί να ελεγχθεί αυτή τη στιγμή ({why}). Η ίδια εντολή "
    "συνεχίζει από εκεί",
)

# ---------- the file of the model ----------

NO_FILE: Final[Say] = ("there is no file {name}", "δεν υπάρχει το αρχείο {name}")
NO_JSON: Final[Say] = ("{name} does not read as JSON", "το {name} δεν διαβάζεται ως JSON")
WANTED: Final[Say] = (
    "{name} has to say command, provider_id, model_id and version, and may say quantization and "
    "most_usd",
    "το {name} πρέπει να λέει command, provider_id, model_id και version, και μπορεί να λέει "
    "quantization και most_usd",
)
EMPTY: Final[Say] = (
    "{name}: command is a list of words, provider_id, model_id and version are words that are not "
    "empty, and most_usd is a number from 0 on",
    "{name}: το command είναι μια λίστα με λέξεις, τα provider_id, model_id και version είναι "
    "λέξεις που δεν είναι κενές, και το most_usd είναι ένας αριθμός από το 0 και πάνω",
)
NO_PROGRAM: Final[Say] = ("there is no program {name}", "δεν υπάρχει το πρόγραμμα {name}")
