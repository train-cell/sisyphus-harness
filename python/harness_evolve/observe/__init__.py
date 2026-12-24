"""Watching the work of a person: what failed, why, what fails again and again, and whether it can
be shown once more (plan §10.1 steps 1 to 3, H10). It sees codes, names of tools and numbers. No
text of a conversation is ever asked for, and the kernel would not give it.
"""

from harness_evolve.observe.cases import Case, Occasion, Overview, open_cases
from harness_evolve.observe.diagnose import CAUSES, Diagnosis, diagnose
from harness_evolve.observe.observer import Look, Observer
from harness_evolve.observe.record import Run
from harness_evolve.observe.reproduce import Reproduction, Tries, reproduce

__all__ = [
    "CAUSES",
    "Case",
    "Diagnosis",
    "Look",
    "Observer",
    "Occasion",
    "Overview",
    "Reproduction",
    "Run",
    "Tries",
    "diagnose",
    "open_cases",
    "reproduce",
]
