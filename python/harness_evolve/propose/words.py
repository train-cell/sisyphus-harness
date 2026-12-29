"""What the engine says about a change and about its refusals, in English and in Greek."""

from __future__ import annotations

from typing import Final

from harness_evolve.observe.cases import Case
from harness_evolve.observe.diagnose import unread_in
from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import Say, say
from harness_evolve.propose.part import Part

# Why there is no proposal. The first ones say what helps instead.
REASONS: Final[dict[str, Say]] = {
    "locked": ("{more}", "{more}"),
    "check_input": (
        "Something was not there. Look for the input before a model is asked. A change of the "
        "harness cannot make a file appear.",
        "Κάτι έλειπε. Έλεγξε την είσοδο πριν ρωτηθεί μοντέλο. Μια αλλαγή στο harness δεν μπορεί "
        "να φτιάξει ένα αρχείο που λείπει.",
    ),
    "explain": (
        "A right was refused. That is explained to the person, and more rights are never asked "
        "for.",
        "Δεν επιτράπηκε κάτι. Αυτό εξηγείται στον άνθρωπο, και δεν ζητάω ποτέ περισσότερα "
        "δικαιώματα.",
    ),
    "grow": (
        "An ability is missing. A new part is made on another way.",
        "Λείπει μια δυνατότητα. Τα νέα κομμάτια φτιάχνονται από άλλον δρόμο.",
    ),
    "learn": (
        "The same work comes again and again. It can be learned as a skill.",
        "Η ίδια δουλειά ξανάρχεται. Μπορεί να γίνει skill με τη μάθηση.",
    ),
    "measure": (
        "A short form of an output hid what the model needed. Switch the short forms off for this "
        "model (flags set context.output_filters off --model MODEL), or let the search for "
        "switches measure them (python -m harness_evolve flags).",
        "Η σύντομη μορφή μιας εξόδου έκρυβε κάτι που χρειαζόταν το μοντέλο. Κλείσε τις σύντομες "
        "μορφές για αυτό το μοντέλο (flags set context.output_filters off --model MODEL), ή άσε "
        "την αναζήτηση διακοπτών να τις μετρήσει (python -m harness_evolve flags).",
    ),
    "not_shown": (
        "The weakness could not be shown again, so it is only watched: {more}",
        "Το πρόβλημα δεν ξαναφάνηκε, οπότε μόνο το παρακολουθώ: {more}",
    ),
    "nothing_left": (
        "The rules have no more changes for this cause. {more}",
        "Δεν υπάρχει άλλη έτοιμη αλλαγή για αυτή την αιτία. {more}",
    ),
    "nothing_found": ("{more}", "{more}"),
    "waits": ("{more}", "{more}"),
    "queued": (
        "The whole comparison does not fit into the budget now, so nothing was begun: {more}",
        "Όλη η σύγκριση δεν χωράει τώρα στο όριο, οπότε δεν ξεκίνησε τίποτα: {more}",
    ),
    "rests": ("No trial is allowed now: {more}", "Τώρα δεν επιτρέπεται δοκιμή: {more}"),
    "busy": (
        "Somebody else works on this part, or a change of it waits: {more}",
        "Κάποιος άλλος δουλεύει σε αυτό το κομμάτι, ή μια αλλαγή του περιμένει: {more}",
    ),
    "off": ("The owner has this switched off.", "Ο ιδιοκτήτης το έχει κλειστό."),
    "level": (
        "The model may not write this change: {more}",
        "Το μοντέλο δεν επιτρέπεται να γράψει αυτή την αλλαγή: {more}",
    ),
    "unfit": (
        "The text of the model was not taken: {more}",
        "Το κείμενο του μοντέλου δεν έγινε δεκτό: {more}",
    ),
    "ring0": (
        "The change wanted something that only a person changes, so nothing of it was kept: {more}",
        "Η αλλαγή ήθελε κάτι που αλλάζει μόνο ο άνθρωπος, οπότε δεν κρατήθηκε τίποτα: {more}",
    ),
    "covered": (
        "The program itself stays as it is. Something smaller comes first: {more}",
        "Το ίδιο το πρόγραμμα μένει όπως είναι. Πρώτα δοκιμάζεται κάτι μικρότερο: {more}",
    ),
    "held": ("The part is left alone: {more}", "Το κομμάτι μένει όπως είναι: {more}"),
    "refused": ("The kernel refused it: {more}", "Ο πυρήνας το αρνήθηκε: {more}"),
}


_WEAKNESS: Final[Say] = (
    "In {independent} independent tasks of the last 30 days: {cause}.",
    "Σε {independent} ανεξάρτητες δουλειές των τελευταίων 30 ημερών: {cause}.",
)
_CAUSES: Final[dict[str, Say]] = {
    "context_loss": (
        "what was agreed got lost when the conversation was shortened",
        "χάθηκε κάτι που είχε συμφωνηθεί, όταν συντομεύτηκε η συζήτηση",
    ),
    "retrieval_failure": (
        "something that is there was not found",
        "δεν βρέθηκε κάτι που υπάρχει",
    ),
    "wrong_project": ("the work was done in the wrong project", "η δουλειά έγινε σε λάθος project"),
    "wrong_tool": (
        "a tool was called in a wrong way",
        "ένα εργαλείο χρησιμοποιήθηκε με λάθος τρόπο",
    ),
    "invalid_provider_output": (
        "the answer of the model did not have the form that was asked for",
        "η απάντηση του μοντέλου δεν είχε τη μορφή που ζητήθηκε",
    ),
    "failed_verification": (
        "the work did not pass its checks",
        "η δουλειά δεν πέρασε τους ελέγχους της",
    ),
    "model_limit": (
        "the model ran into a limit without a result",
        "το μοντέλο έφτασε σε ένα όριο χωρίς αποτέλεσμα",
    ),
}
_UNREAD: Final[Say] = (
    "the code index reads no file of the language of these projects ({name})",
    "το ευρετήριο κώδικα δεν διαβάζει τη γλώσσα αυτών των έργων ({name})",
)
SOLVED: Final[Say] = ("goes wrong now and is solved", "τώρα πάει λάθος και θα λύνεται")
RISK: Final[Say] = (
    "goes right now, and the change could distract from it",
    "τώρα πάει σωστά, και η αλλαγή ίσως το χαλάσει",
)


# A person said it once, and once is enough for them.
LESSON: Final = "lesson"
# Nobody knows yet how something of the program does with a model.
UNMEASURED: Final = "unmeasured"
# `skills lock` (`packages/cli/src/commands/skills.ts`).
LOCKED: Final[Say] = (
    "{name} is locked by its person, so it is left alone",
    "το {name} είναι κλειδωμένο, οπότε μένει όπως είναι",
)
BY_HAND: Final[Say] = (
    "{name} was changed by hand, so it is left alone",
    "το {name} άλλαξε με το χέρι, οπότε μένει όπως είναι",
)
NOT_COMMITTED: Final[Say] = (
    "{files} is not in your checkout as in its last commit. The author begins with the commit, so "
    "commit your work or put it aside first",
    "το {files} δεν είναι στο checkout σου όπως στο τελευταίο commit. Ο συγγραφέας ξεκινά από το "
    "commit, οπότε κάνε πρώτα commit τη δουλειά σου ή βάλ' την στην άκρη",
)
LOST: Final[Say] = (
    "the program was stopped while the model was writing. Its answer is lost, and what it can have "
    "used at most is charged",
    "το πρόγραμμα σταμάτησε ενώ έγραφε το μοντέλο. Η απάντηση χάθηκε, και χρεώθηκε το πολύ που "
    "μπορεί να ξόδεψε",
)
_TAUGHT: Final[Say] = (
    "Without this lesson the same request went wrong again when it was tried.",
    "Χωρίς αυτό το μάθημα το ίδιο αίτημα πήγε πάλι λάθος, όταν δοκιμάστηκε.",
)


BEGAN_AS_REPORT: Final[Say] = (
    "This search began with --report-only, so nothing was set aside for the comparison of the "
    "gate, and nothing is proposed.",
    "Αυτή η αναζήτηση ξεκίνησε με --report-only, οπότε δεν κρατήθηκε τίποτα για τη σύγκριση του "
    "ελέγχου και δεν προτείνεται τίποτα.",
)
CHEAPER: Final[Say] = (
    "solved as before, with fewer tokens",
    "λύνεται όπως πριν, με λιγότερα tokens",
)
_SWITCHES: Final[Say] = (
    "Nobody had measured which switches of the program help this model",
    "Κανείς δεν είχε μετρήσει ποιοι διακόπτες του προγράμματος βοηθούν αυτό το μοντέλο",
)


def weakness(case: Case) -> str:
    if case.cause == UNMEASURED:
        return say(_SWITCHES, case.language)
    if case.cause == LESSON:
        return say(_TAUGHT, case.language)
    unread = unread_in(case.at)
    known = _CAUSES[case.cause] if unread is None else _UNREAD
    cause = say(known, case.language).format(name=unread)
    return say(_WEAKNESS, case.language).format(independent=case.independent, cause=cause)


_BACK: Final[Say] = (
    "Go back to {name} {version} (store.rollback)",
    "Γύρισε στο {name} {version} (store.rollback)",
)
_AWAY: Final[Say] = (
    "Put {name} away (store.archive_organ)",
    "Βάλε στην άκρη το {name} (store.archive_organ)",
)


def undo(part: Part, language: str | None) -> list[Json]:
    """A method of the kernel, which works also when the engine is switched off."""
    text = say(_AWAY if part.sha256 is None else _BACK, language)
    return [{"step": 1, "action": text.format(name=part.artifact_id, version=part.version)}]
