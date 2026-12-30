"""What the engine says about a night, in English and in Greek: one sentence, with no word of a
conversation in it. The codes and the numbers stand beside it in the record."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Final

from harness_protocol.brand_generated import COMMAND

from harness_evolve.propose.operators import Say

# What has to be there before anything begins.
OFF: Final = "off"
SWITCHED_OFF: Final = "switched_off"
NO_MODEL: Final = "no_model"
NOT_LOCAL: Final = "not_local"
NO_ANSWER: Final = "no_answer"
NOT_THERE: Final = "not_there"
NO_KEY: Final = "no_key"
NO_ARM: Final = "no_arm"
WANTS_KEY: Final = "wants_key"
NO_KEY_THERE: Final = "no_key_there"
NOT_READ: Final = "not_read"
NOT_COUNTED: Final = "not_counted"
NO_CRITIC: Final = "no_critic"
NO_TASKS: Final = "no_tasks"
NO_ROOM: Final = "no_room"
MONTH: Final = "month"
BRAKE: Final = "brake"
# Why nothing more was done.
NO_CASE: Final = "no_case"
NOTHING_CAME: Final = "nothing_came"
ONE_A_NIGHT: Final = "one_a_night"
OTHER_MODEL: Final = "other_model"
WAITS: Final = "waits"
ON_ITS_WAY: Final = "on_its_way"
FILTER_HIDES: Final = "filter_hides"
TOO_DEAR: Final = "too_dear"
NO_EXAMPLES: Final = "no_examples"
NOT_PAID: Final = "not_paid"
TOO_LATE: Final = "too_late"
TOOLS_OFF: Final = "tools_off"
WORDS_STAY: Final = "words_stay"
NOT_WAITING: Final = "not_waiting"
# What has become of a change.
GOES_ON: Final = "goes_on"
FAILED: Final = "failed"
ACCEPTED: Final = "accepted"
BY_ITSELF: Final = "by_itself"
REJECTED: Final = "rejected"
UNDECIDED: Final = "undecided"
READY: Final = "ready"

_SAYS: Final[dict[str, Say]] = {
    OFF: (
        "Nothing was tried, because the owner has switched changes off: {command} evolve on.",
        "Δεν δοκιμάστηκε τίποτα, γιατί οι αλλαγές είναι κλειστές: {command} evolve on.",
    ),
    SWITCHED_OFF: (
        "The work was stopped, because the owner has switched changes off: {command} evolve on.",
        "Η δουλειά σταμάτησε, γιατί οι αλλαγές έκλεισαν: {command} evolve on.",
    ),
    NO_MODEL: (
        "Nothing was tried, because no model is set up: {command} models find.",
        "Δεν δοκιμάστηκε τίποτα, γιατί δεν έχει οριστεί μοντέλο: {command} models find.",
    ),
    NOT_LOCAL: (
        "Nothing was tried, because {model} costs money or does not work on this computer, and the "
        "night asks such a model only within the budget that you set for exactly that: {command} "
        "flags set trust.night_dollars DOLLARS.",
        "Δεν δοκιμάστηκε τίποτα, γιατί το {model} κοστίζει χρήματα ή δεν τρέχει σε αυτόν τον "
        "υπολογιστή, και η νύχτα ρωτά τέτοιο μοντέλο μόνο μέσα στο ποσό που ορίζεις για αυτό: "
        "{command} flags set trust.night_dollars ΔΟΛΑΡΙΑ.",
    ),
    NO_ANSWER: (
        "Nothing was tried, because {model} does not answer. Start its server.",
        "Δεν δοκιμάστηκε τίποτα, γιατί το {model} δεν απαντά. Ξεκίνα τον server του.",
    ),
    NOT_THERE: (
        "Nothing was tried, because the server of {model} answers and does not have this model "
        "now.",
        "Δεν δοκιμάστηκε τίποτα, γιατί ο server του {model} απαντά και δεν έχει τώρα αυτό το "
        "μοντέλο.",
    ),
    NO_KEY: (
        "Nothing was tried, because the key of {model} is not stored: {command} key set NAME.",
        "Δεν δοκιμάστηκε τίποτα, γιατί το κλειδί του {model} δεν έχει αποθηκευτεί: {command} key "
        "set NAME.",
    ),
    WANTS_KEY: (
        "Nothing was tried, because the server of {model} wants a key and config/models.json names "
        "none for it.",
        "Δεν δοκιμάστηκε τίποτα, γιατί ο server του {model} ζητά κλειδί και το config/models.json "
        "δεν λέει ποιο.",
    ),
    NO_KEY_THERE: (
        "Nothing was tried, because {model} wants a key, and an attempt has an empty home without "
        "it: {why}",
        "Δεν δοκιμάστηκε τίποτα, γιατί το {model} θέλει κλειδί, και κάθε δοκιμή έχει άδειο σπίτι "
        "χωρίς αυτό: {why}",
    ),
    NOT_READ: (
        "Nothing that costs money was tried, because the record of a night does not read ({file}), "
        "so nobody knows what the last month has cost.",
        "Δεν δοκιμάστηκε τίποτα που κοστίζει, γιατί το αρχείο μιας νύχτας δεν διαβάζεται ({file}), "
        "και κανείς δεν ξέρει τι κόστισε ο τελευταίος μήνας.",
    ),
    NOT_COUNTED: (
        "Nothing that costs money was tried, because nobody has counted what a step of {file} has "
        "cost: it was cut off.",
        "Δεν δοκιμάστηκε τίποτα που κοστίζει, γιατί κανείς δεν μέτρησε τι κόστισε ένα βήμα στο "
        "{file}: κόπηκε στη μέση.",
    ),
    NO_ARM: (
        "Nothing was tried, because this harness cannot work with {model} in an empty home: {why}",
        "Δεν δοκιμάστηκε τίποτα, γιατί το harness δεν μπορεί να δουλέψει με το {model} σε άδειο "
        "σπίτι: {why}",
    ),
    NO_CRITIC: (
        "Nothing was tried, because no model here is measured, so nobody may judge a change: "
        "{command} bench model {model}.",
        "Δεν δοκιμάστηκε τίποτα, γιατί κανένα μοντέλο εδώ δεν έχει μετρηθεί, οπότε κανένα δεν "
        "μπορεί να κρίνει μια αλλαγή: {command} bench model {model}.",
    ),
    NO_TASKS: (
        "Nothing was tried, because the program that makes the unseen tasks is not there. It comes "
        "with a checkout.",
        "Δεν δοκιμάστηκε τίποτα, γιατί λείπει το πρόγραμμα που φτιάχνει τις άγνωστες ασκήσεις. "
        "Υπάρχει μόνο σε checkout.",
    ),
    NO_ROOM: (
        "Nothing was tried, because the disk has only {free} GB free, and a night needs {needed}.",
        "Δεν δοκιμάστηκε τίποτα, γιατί ο δίσκος έχει μόνο {free} GB ελεύθερα, και μια νύχτα "
        "χρειάζεται {needed}.",
    ),
    MONTH: (
        "No new change was tried, because the last month of trials has cost more than it saved: "
        "{command} evolve costs shows it, and {command} evolve go-on ends the pause.",
        "Δεν δοκιμάστηκε νέα αλλαγή, γιατί οι δοκιμές του τελευταίου μήνα κόστισαν περισσότερα από "
        "όσα γλίτωσαν: το {command} evolve costs τα δείχνει, και το {command} evolve go-on "
        "τελειώνει την παύση.",
    ),
    BRAKE: (
        "No change was tried, because too many of them failed one after the other. Look at them "
        "({command} evolve), and then let it go on: {command} evolve release all.",
        "Δεν δοκιμάστηκε αλλαγή, γιατί πολλές απέτυχαν στη σειρά. Κοίταξέ τες ({command} evolve), "
        "και μετά άσε το να συνεχίσει: {command} evolve release all.",
    ),
    NO_CASE: (
        "Nothing was tried: nothing went wrong again and again that a change could help.",
        "Δεν δοκιμάστηκε τίποτα: δεν πήγε κάτι στραβά ξανά και ξανά που το διορθώνει μια αλλαγή.",
    ),
    FILTER_HIDES: (
        "The short form of an output ({form}) was not enough for {model}: in {count} tasks it has "
        "read the whole one again and again. {command} flags set context.output_filters off "
        "--model {model} switches the short forms off for it.",
        "Η σύντομη μορφή μιας εξόδου ({form}) δεν έφτασε στο {model}: σε {count} εργασίες διάβασε "
        "ξανά και ξανά ολόκληρη την έξοδο. Με {command} flags set context.output_filters off "
        "--model {model} κλείνουν οι σύντομες μορφές για αυτό.",
    ),
    ON_ITS_WAY: (
        "Nothing new was tried: the change of {part} for the same weakness is not at its end yet. "
        "See it: {command} evolve show {change}.",
        "Δεν δοκιμάστηκε κάτι νέο: η αλλαγή στο {part} για την ίδια αδυναμία δεν τελείωσε ακόμη. "
        "Δες την: {command} evolve show {change}.",
    ),
    NOTHING_CAME: (
        "Nothing came of {count} weaknesses and waiting changes. The first one: {why}",
        "Δεν βγήκε κάτι από {count} αδυναμίες και αλλαγές που περιμένουν. Η πρώτη: {why}",
    ),
    ONE_A_NIGHT: (
        "This night has brought one change to its end already. The next one comes tomorrow.",
        "Αυτή η νύχτα έφερε ήδη μία αλλαγή ως το τέλος. Η επόμενη έρχεται αύριο.",
    ),
    OTHER_MODEL: (
        "A weakness or a change belongs to {model}, and the night cannot ask that model now.",
        "Μια αδυναμία ή μια αλλαγή αφορά το {model}, και η νύχτα δεν μπορεί να το ρωτήσει τώρα.",
    ),
    WAITS: (
        "A change of {part} waits: nobody was able enough to judge it, or somebody works on it. "
        "Until its time is over it can go on.",
        "Μια αλλαγή στο {part} περιμένει: κανείς δεν ήταν αρκετά ικανός να την κρίνει, ή κάποιος "
        "δουλεύει σε αυτή. Μέχρι να λήξει ο χρόνος της μπορεί να συνεχίσει.",
    ),
    NO_EXAMPLES: (
        "A lesson for {part} waits. It has one example and a proof needs {needed}, so nobody can "
        "prove it yet: {command} evolve.",
        "Ένα μάθημα για το {part} περιμένει. Έχει ένα παράδειγμα και μια απόδειξη χρειάζεται "
        "{needed}, οπότε ακόμα δεν μπορεί να αποδειχτεί: {command} evolve.",
    ),
    NOT_PAID: (
        "A change of {part} waits, and nobody can try it: nothing is set aside for its trial. "
        "What it is: {command} evolve show {change}. Take it back: {command} undo {change}.",
        "Μια αλλαγή στο {part} περιμένει, και κανείς δεν μπορεί να τη δοκιμάσει: δεν έχει κρατηθεί "
        "τίποτα για τη δοκιμή της. Δες τη: {command} evolve show {change}. Πάρ' την πίσω: "
        "{command} undo {change}.",
    ),
    TOO_LATE: (
        "The time for the trial of a change of {part} is over, so it makes room: {command} evolve "
        "show {change}.",
        "Ο χρόνος για τη δοκιμή μιας αλλαγής στο {part} πέρασε, οπότε αφήνει τη θέση της: "
        "{command} evolve show {change}.",
    ),
    TOOLS_OFF: (
        "The trial of {part} waits: a conversation gets the tools of a plugin only with the switch "
        "{flag}, and it is off: {command} flags set {flag} on.",
        "Η δοκιμή του {part} περιμένει: μια συνομιλία παίρνει τα εργαλεία ενός πρόσθετου μόνο με "
        "τον διακόπτη {flag}, και είναι κλειστός: {command} flags set {flag} on.",
    ),
    WORDS_STAY: (
        "The trial of {part} waits: it has words of yours from conversations that may not go to "
        "{model}, which does not work on this computer. A model here that was measured may judge "
        "it: {command} bench model PROVIDER/MODEL. Or make the job yourself: {command} cron task.",
        "Η δοκιμή του {part} περιμένει: έχει δικά σου λόγια από συνομιλίες που δεν επιτρέπεται να "
        "πάνε στο {model}, το οποίο δεν τρέχει σε αυτόν τον υπολογιστή. Μπορεί να το κρίνει ένα "
        "μοντέλο εδώ που έχει μετρηθεί: {command} bench model ΠΑΡΟΧΟΣ/ΜΟΝΤΕΛΟ. Ή φτιάξε τη δουλειά "
        "μόνος σου: {command} cron task.",
    ),
    NOT_WAITING: (
        "The change {change} does not wait for a trial: {command} evolve show {change}.",
        "Η αλλαγή {change} δεν περιμένει δοκιμή: {command} evolve show {change}.",
    ),
    TOO_DEAR: (
        "The whole trial can cost {cost} dollars, and {left} of what you allow the night are left.",
        "Όλη η δοκιμή μπορεί να κοστίσει {cost} δολάρια, και από όσα επιτρέπεις στη νύχτα μένουν "
        "{left}.",
    ),
    GOES_ON: (
        "The proof of a change of {part} was stopped after {used}. It goes on where it was.",
        "Η απόδειξη μιας αλλαγής στο {part} σταμάτησε μετά από {used}. Συνεχίζει από εκεί που "
        "έμεινε.",
    ),
    FAILED: (
        "The proof of a change of {part} cannot go on ({why}). Nothing that is in use has changed.",
        "Η απόδειξη μιας αλλαγής στο {part} δεν μπορεί να συνεχίσει ({why}). Τίποτα από όσα "
        "χρησιμοποιείς δεν άλλαξε.",
    ),
    ACCEPTED: (
        "A change of {part} has passed every check: {used}. It waits for your yes: {command} "
        "evolve show {change}.",
        "Μια αλλαγή στο {part} πέρασε όλους τους ελέγχους: {used}. Περιμένει το ναι σου: "
        "{command} evolve show {change}.",
    ),
    BY_ITSELF: (
        "A change of {part} has passed every check: {used}. You have allowed such changes, so it "
        "is watched first and then tried in one project: {command} evolve show {change}.",
        "Μια αλλαγή στο {part} πέρασε όλους τους ελέγχους: {used}. Έχεις επιτρέψει τέτοιες "
        "αλλαγές, οπότε πρώτα παρακολουθείται και μετά δοκιμάζεται σε ένα project: {command} "
        "evolve show {change}.",
    ),
    REJECTED: (
        "A change of {part} was tried and refused ({why}): {used}. Nothing that is in use has "
        "changed.",
        "Μια αλλαγή στο {part} δοκιμάστηκε και απορρίφθηκε ({why}): {used}. Τίποτα από όσα "
        "χρησιμοποιείς δεν άλλαξε.",
    ),
    UNDECIDED: (
        "A change of {part} was tried, and the numbers do not say enough ({why}): {used}. Nothing "
        "that is in use has changed.",
        "Μια αλλαγή στο {part} δοκιμάστηκε, και οι αριθμοί δεν αρκούν ({why}): {used}. Τίποτα από "
        "όσα χρησιμοποιείς δεν άλλαξε.",
    ),
    READY: (
        "There is something to do: {what}.",
        "Υπάρχει κάτι να γίνει: {what}.",
    ),
}
_USED: Final[Say] = (
    "{attempts} attempts, {tokens} tokens",
    "{attempts} δοκιμές, {tokens} tokens",
)
_COST: Final[Say] = (", at most {dollars} dollars", ", το πολύ {dollars} δολάρια")
_NOBODY_COUNTED: Final[Say] = (
    ", and nobody knows how many dollars",
    ", και κανείς δεν ξέρει πόσα δολάρια",
)
# How a sentence begins, and how it does when the same night has tried something before.
_MORE: Final[dict[str, tuple[Say, ...]]] = {
    "en": (
        ("Nothing was tried", "Nothing more was tried"),
        ("Nothing that costs", "Nothing more that costs"),
        ("No change was tried", "No other change was tried"),
    ),
    "el": (
        ("Δεν δοκιμάστηκε τίποτα", "Δεν δοκιμάστηκε τίποτα άλλο"),
        ("Δεν δοκιμάστηκε αλλαγή", "Δεν δοκιμάστηκε άλλη αλλαγή"),
    ),
}


@dataclass(frozen=True, slots=True)
class Said:
    """One code, and the sentence for a person in both languages."""

    code: str
    text: dict[str, str] = field(default_factory=dict)


def said(code: str, **facts: object) -> Said:
    """A fact that is not the same in both languages comes as a pair."""
    text = {}
    for at, language in enumerate(("en", "el")):
        mine = {name: fact[at] if isinstance(fact, tuple) else fact for name, fact in facts.items()}
        text[language] = _SAYS[code][at].format(command=COMMAND, **mine)
    return Said(code, text)


def after_others(why: Said) -> Said:
    """The same sentence for a night that has tried something already."""
    text = dict(why.text)
    for language, sentence in why.text.items():
        for alone, later in _MORE[language]:
            if sentence.startswith(alone):
                text[language] = later + sentence.removeprefix(alone)
    return Said(why.code, text)


def used(attempts: int, tokens: int | None, dollars: float | None = 0.0) -> tuple[str, str]:
    """A model of this computer costs nothing, and that is not worth a word."""
    cost = ("", "")
    if dollars is None:
        cost = _NOBODY_COUNTED
    elif dollars > 0:
        shown = f"{math.ceil(dollars * 100) / 100:.2f}"
        cost = (_COST[0].format(dollars=shown), _COST[1].format(dollars=shown))
    counted = ("an unknown number of", "άγνωστος αριθμός από") if tokens is None else None
    english, greek = counted or (f"{tokens:,}", f"{tokens:,}".replace(",", "."))
    return (
        _USED[0].format(attempts=f"{attempts:,}", tokens=english) + cost[0],
        _USED[1].format(attempts=f"{attempts:,}".replace(",", "."), tokens=greek) + cost[1],
    )
