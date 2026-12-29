"""What an offered job says to a person, in English and in Greek (decision D40)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Final

from harness_evolve.observe.examples import GREEK
from harness_evolve.propose.operators import Say

_DAYS: Final[Mapping[bool, Sequence[str]]] = {
    False: ("Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"),
    True: ("Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο", "Κυριακή"),
}


def days_of(weekdays: Sequence[int], language: str | None) -> str:
    """The days as a person says them. Monday is 1."""
    is_greek = language == GREEK
    if len(weekdays) == 7:
        return "κάθε μέρα" if is_greek else "every day"
    if tuple(weekdays) == (1, 2, 3, 4, 5):
        return "κάθε εργάσιμη" if is_greek else "on every working day"
    names = [_DAYS[is_greek][day - 1] for day in weekdays]
    said = (" και " if is_greek else " and ").join(names)
    return f"κάθε {said}" if is_greek else f"on {said}"


# ---------- in the part ----------

# One line for a model, which may be told it in either language.
TOOL: Final = (
    "The job on offer for what this person asks for again and again. Says when it comes, what it "
    "may touch and what it may use; it starts nothing. Η δουλειά που προτείνεται για αυτό που "
    "ζητάει συχνά ο άνθρωπος: λέει πότε έρχεται, τι αγγίζει και πόσα ξοδεύει."
)
WHEN: Final[Say] = ("{days} at {at}", "{days} στις {at}")
PURPOSE: Final[Say] = ("A job on offer: {goal}", "Μια δουλειά που προτείνεται: {goal}")
README: Final[Say] = (
    "# A job on offer\n\n> {goal}\n\nYou asked for this in the same words on {days} days, at about "
    "the same time. The job would come {when} ({zone}). {may} Kinds of tools: {tools}.\n\nNothing "
    "runs from here. `cron task --offer` shows its next moments and makes a job of it after your "
    "yes.\n",
    "# Μια δουλειά που προτείνεται\n\n> {goal}\n\nΤο ζήτησες με τα ίδια λόγια σε {days} μέρες, "
    "περίπου την ίδια ώρα. Θα ερχόταν {when} ({zone}). {may} Είδη εργαλείων: {tools}.\n\nΑπό εδώ "
    "δεν τρέχει τίποτα. Το `cron task --offer` δείχνει τις επόμενες φορές και, μετά το ναι σου, "
    "την κάνει κανονική δουλειά.\n",
)
MAY: Final[Mapping[str, Say]] = {
    "plan": (
        "It reads the project and changes nothing.",
        "Διαβάζει το project και δεν αλλάζει τίποτα.",
    ),
    "worktree": (
        "It works in a copy of the last commit, and its changes wait for you.",
        "Δουλεύει σε αντίγραφο του τελευταίου commit, και οι αλλαγές της περιμένουν εσένα.",
    ),
}
TEST: Final[Say] = ("The README names the time zone", "Το README ονομάζει τη ζώνη ώρας")
UNINSTALL: Final[tuple[Say, ...]] = (
    ("Turn it off: plugin off, and the offer is gone from the list of the jobs",
     "Κλείσε το: plugin off, και η πρόταση φεύγει από τη λίστα με τις δουλειές"),
    ("A job that you have made of it stays yours: cron pause stops it",
     "Η δουλειά που έφτιαξες από αυτό μένει δική σου: τη σταματά το cron pause"),
)  # fmt: skip

# ---------- in the contract ----------

WEAKNESS: Final[Say] = (
    "You asked for the same work {times} times on {days} different days, at about the same time, "
    "and did it by hand each time.",
    "Ζήτησες την ίδια δουλειά {times} φορές σε {days} διαφορετικές μέρες, περίπου την ίδια ώρα, "
    "και κάθε φορά με το χέρι.",
)
# `evolve approve` shows 400 letters, so what it may do stands before the words of the request.
WHAT: Final[Say] = (
    "A job on offer, {days} at {at} ({zone}). {may} Your yes only puts it into the list of `cron`: "
    "nothing runs before `cron task --offer` and a second yes. It does what you have asked for: "
    "“{goal}”.",
    "Μια δουλειά που προτείνεται, {days} στις {at} ({zone}). {may} Το ναι σου τη βάζει μόνο στη "
    "λίστα του `cron`: τίποτα δεν τρέχει πριν από το `cron task --offer` και ένα δεύτερο ναι. "
    "Κάνει αυτό που ζητούσες: «{goal}».",
)

# ---------- why there is none ----------

NO_ROUTINE: Final[Say] = (
    "in the last 30 days you did not ask for the same thing in the same words on three different "
    "days at about the same time, so there is no job to offer. `cron task` makes one of your own",
    "τις τελευταίες 30 ημέρες δεν ζήτησες το ίδιο πράγμα με τα ίδια λόγια σε τρεις διαφορετικές "
    "μέρες περίπου την ίδια ώρα, οπότε δεν υπάρχει δουλειά για πρόταση. Με `cron task` φτιάχνεις "
    "μια δική σου",
)
IS_THERE: Final[Say] = (
    "you have a job that does it already: “{goal}”. `cron` shows it",
    "έχεις ήδη μια δουλειά που το κάνει: «{goal}». Τη δείχνει το `cron`",
)
OFFERED: Final[Say] = (
    "it is on offer already: “{goal}”. `cron task --offer {name}` makes a job of it",
    "προτείνεται ήδη: «{goal}». Με `cron task --offer {name}` γίνεται κανονική δουλειά",
)
PUT_AWAY: Final[Say] = (
    "you have seen this offer and put it away: “{goal}”. `plugin on {name}` brings it back",
    "αυτή την πρόταση την είδες και την έβαλες στην άκρη: «{goal}». Τη φέρνει πίσω το "
    "`plugin on {name}`",
)
DECLINED: Final[Say] = (
    "this offer was made once and it did not stay ({why}): “{goal}”. It does not come again. "
    "`cron task` makes the job",
    "αυτή η πρόταση έγινε μια φορά και δεν έμεινε ({why}): «{goal}». Δεν ξαναέρχεται. Με "
    "`cron task` φτιάχνεις τη δουλειά",
)
UNREADABLE: Final[Say] = (
    "one of your jobs cannot be read, so nobody can tell whether it does this already: {why}",
    "μια από τις δουλειές σου δεν διαβάζεται, οπότε κανείς δεν ξέρει αν κάνει ήδη αυτό: {why}",
)
PROTECTED: Final[Say] = (
    "what you ask for is about a part of the program itself ({named}). Only a person changes that, "
    "and no job is offered for it",
    "αυτό που ζητάς αφορά ένα κομμάτι του ίδιου του προγράμματος ({named}). Το αλλάζει μόνο "
    "άνθρωπος, και δεν προτείνεται δουλειά γι' αυτό",
)
PRIVATE: Final[Say] = (
    "what you ask for has something private in it ({found}), and the words of an offer go to the "
    "model that judges it. `cron task` makes the job without one",
    "αυτό που ζητάς έχει κάτι ιδιωτικό ({found}), και τα λόγια μιας πρότασης τα διαβάζει το "
    "μοντέλο που την κρίνει. Με `cron task` γίνεται η δουλειά χωρίς αυτό",
)
KEPT_AWAY: Final[Say] = (
    "what you ask for names something that no model may see (#noai, or a folder private), so "
    "nothing is made of it",
    "αυτό που ζητάς ονομάζει κάτι που δεν πρέπει να δει κανένα μοντέλο (#noai ή φάκελο private), "
    "οπότε δεν φτιάχνεται τίποτα από αυτό",
)
LONG: Final[Say] = (
    "what you ask for has more than {most} letters. `cron task` makes a job of it",
    "αυτό που ζητάς έχει πάνω από {most} γράμματα. Με `cron task` γίνεται δουλειά",
)
HIDDEN: Final[Say] = (
    "what you ask for has signs that nobody sees, so it may not be your own text. No job is "
    "offered for it",
    "αυτό που ζητάς έχει σημάδια που δεν φαίνονται, οπότε ίσως δεν είναι δικό σου κείμενο. Δεν "
    "προτείνεται δουλειά γι' αυτό",
)
NO_COPY: Final[Say] = (
    "“{goal}” changes files, and the project has no commit. A job works in a copy of the last one, "
    "so none is offered",
    "«{goal}»: αλλάζει αρχεία, και το project δεν έχει commit. Μια δουλειά δουλεύει σε αντίγραφο "
    "του τελευταίου, οπότε δεν προτείνεται",
)
NO_PLACE: Final[Say] = (
    "“{goal}” could change other places each time, so no job is offered: there is no place that "
    "all of them could change",
    "«{goal}»: κάθε φορά μπορούσε να αλλάξει άλλα σημεία, οπότε δεν προτείνεται δουλειά: κανένα "
    "σημείο δεν ήταν κοινό",
)
NO_TOOLS: Final[Say] = (
    "“{goal}” had no kind of tool each time that a job may have, so none is offered",
    "«{goal}»: δεν υπήρχε είδος εργαλείου που να το είχε κάθε φορά και να το επιτρέπεται να το "
    "έχει μια δουλειά, οπότε δεν προτείνεται",
)
GOES_ON: Final[Say] = (
    "it was made before ({candidate}), so it goes on from there",
    "έχει ήδη φτιαχτεί ({candidate}), οπότε συνεχίζει από εκεί",
)
LATER: Final[Say] = (
    "the offer is made, and it cannot be checked at this moment ({why}). The same command goes on "
    "from there",
    "η πρόταση φτιάχτηκε, αλλά δεν μπορεί να ελεγχθεί αυτή τη στιγμή ({why}). Η ίδια εντολή "
    "συνεχίζει από εκεί",
)
COOLDOWN: Final[Say] = (
    "an attempt at this offer did not work out in the last 24 hours. It can be tried again 24 "
    "hours after that one began",
    "μια προσπάθεια γι' αυτή την πρόταση δεν πέτυχε τις τελευταίες 24 ώρες. Γίνεται ξανά 24 ώρες "
    "μετά την αρχή εκείνης",
)
REFUSED: Final[Say] = (
    "the program does not take this offer: {why}. It can be tried again in 24 hours",
    "το πρόγραμμα δεν δέχεται αυτή την πρόταση: {why}. Μπορεί να δοκιμαστεί ξανά σε 24 ώρες",
)
FAILED: Final[Say] = (
    "the offer did not pass its checks, so it was thrown away: {why}. It can be tried again in 24 "
    "hours",
    "η πρόταση δεν πέρασε τους ελέγχους και πετάχτηκε: {why}. Μπορεί να δοκιμαστεί ξανά σε 24 ώρες",
)
