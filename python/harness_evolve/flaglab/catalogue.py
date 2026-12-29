"""Which switches the lab tries, and why it leaves the others alone (plan §4 rule 6, D43).

A measurement may decide about the switches that change how one run of one model works. A test
compares `TRIED` and `LEFT_OUT` with all flags of the program, so a new flag stays red until
somebody has decided about it.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from typing import Final

from harness_protocol.canonical import canonical_json

from harness_evolve.propose.operators import Say
from harness_evolve.propose.standing import TRIED

_ONLY_YOU: Final[Say] = ("only you decide about it", "γι' αυτό αποφασίζεις μόνο εσύ")
_YOUR_MEMORY: Final[Say] = (
    "it opens your notes or your conversations to the model, and only you decide about that",
    "ανοίγει στο μοντέλο τις σημειώσεις ή τις συνομιλίες σου, και γι' αυτό αποφασίζεις μόνο εσύ",
)
# Every other flag, by its name or by the first part of it.
LEFT_OUT: Final[Mapping[str, Say]] = {
    **dict.fromkeys(
        ("daemon", "run.refused_calls", "runtime.check_repair"),
        ("it is a number and no switch", "είναι αριθμός και όχι διακόπτης"),
    ),
    "tools.ask": (
        "it asks a person in the middle of the work, and nobody is there in the lab to answer",
        "ρωτά έναν άνθρωπο μέσα στη δουλειά, και στο εργαστήριο δεν είναι κανείς να απαντήσει",
    ),
    "tools.schedule": (
        "it proposes a job to a person, and nobody is there in the lab to say yes",
        "προτείνει μια δουλειά σε έναν άνθρωπο, και στο εργαστήριο δεν είναι κανείς να πει ναι",
    ),
    "runtime.prompt_cache": (
        "it changes the price of a token, and the lab counts how many there are",
        "αλλάζει την τιμή του token, ενώ το εργαστήριο μετρά πόσα είναι",
    ),
    "orchestration": (
        "it is decided before a run begins, and it can bring other models into the task",
        "αποφασίζεται πριν αρχίσει η εκτέλεση, και μπορεί να φέρει κι άλλα μοντέλα στη δουλειά",
    ),
    "tokenizer.calibrated": (
        "each task of the lab begins in an empty home, so there is nothing to learn from",
        "κάθε δοκιμή αρχίζει από άδειο φάκελο, οπότε δεν υπάρχει τίποτα από το οποίο να μάθει",
    ),
    "context.kept_summary": (
        "each task of the lab is a conversation of its own, so none goes on with a shortened one",
        "κάθε δοκιμή είναι δική της συνομιλία, οπότε καμία δεν συνεχίζει μια συντομευμένη",
    ),
    "tools.grown": (
        "it lets the model use parts that you have added, and the tasks of the lab have none",
        "αφήνει το μοντέλο να χρησιμοποιεί μέρη που πρόσθεσες, και το εργαστήριο δεν έχει κανένα",
    ),
    "tools.helper": (
        "it calls another agent into the task, and the lab compares one agent with itself",
        "φέρνει κι άλλον agent στη δουλειά, ενώ το εργαστήριο συγκρίνει έναν με τον εαυτό του",
    ),
    "browser": (
        "the model has it only while you sit at the terminal, and nobody sits there in the lab",
        "το μοντέλο τον έχει μόνο όσο κάθεσαι στο τερματικό, και στο εργαστήριο δεν κάθεται κανείς",
    ),
    "tools.web": (
        "the model has it only while you sit at the terminal, and nobody sits there in the lab",
        "το μοντέλο το έχει μόνο όσο κάθεσαι στο τερματικό, και στο εργαστήριο δεν κάθεται κανείς",
    ),
    **dict.fromkeys(("tools.note", "tools.past", "tools.recall"), _YOUR_MEMORY),
    **dict.fromkeys(
        (
            *("acp", "backend", "evolve", "gateway", "hooks", "learning"),
            *("mcp", "record", "trust", "voice"),
        ),
        _ONLY_YOU,
    ),
}


def why_left_out(flag_id: str) -> Say | None:
    """None for a switch that is tried, and for one that nobody here knows."""
    if flag_id in TRIED:
        return None
    return LEFT_OUT.get(flag_id) or LEFT_OUT.get(flag_id.split(".", 1)[0])


def with_needs(flags: Collection[str]) -> frozenset[str]:
    return frozenset(flags).union(*(TRIED[flag] for flag in flags))


def without(on: frozenset[str], flag: str) -> frozenset[str]:
    """The set without this one, and without the ones that do nothing when it is off."""
    return frozenset(one for one in on if one != flag and flag not in TRIED[one])


def still_working(flags: Collection[str], beside: Collection[str]) -> frozenset[str]:
    """Those of them that do something together with the ones `beside` them."""
    there = {*flags, *beside}
    return frozenset(flag for flag in flags if TRIED[flag] <= there)


def file_of(model_id: str, on: Collection[str]) -> bytes:
    """Every switch is named, also the ones that are off, so nothing beside the file decides."""
    switches = [{"flag_id": flag, "is_on": flag in on} for flag in sorted(TRIED)]
    return f"{canonical_json({'model_id': model_id, 'switches': switches})}\n".encode()
