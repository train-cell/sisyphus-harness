"""A good run of a strong model becomes a skill with which a cheaper model does the same (§9.4)."""

from harness_memory.distill.author import Author, CommandAuthor, Request
from harness_memory.distill.lesson import Lesson, approval_digest, draft_of_run, read_lesson
from harness_memory.distill.loop import Distilled, Limits, NotReached, distill
from harness_memory.distill.purse import KernelPurse, LimitPurse, Purse
from harness_memory.distill.trial import Student, Tally, Trial

__all__ = [
    "Author",
    "CommandAuthor",
    "Distilled",
    "KernelPurse",
    "Lesson",
    "LimitPurse",
    "Limits",
    "NotReached",
    "Purse",
    "Request",
    "Student",
    "Tally",
    "Trial",
    "approval_digest",
    "distill",
    "draft_of_run",
    "read_lesson",
]
