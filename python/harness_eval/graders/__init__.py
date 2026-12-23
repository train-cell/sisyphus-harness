"""Graders (Ring 0): check a task's answers, the self-test that judges them, and the frozen suite.

Command: `python -m harness_eval.graders grade|self-test|verify-frozen|freeze`.
"""

from harness_eval.graders.frozen import FrozenError, freeze, verify_frozen
from harness_eval.graders.grading import grade
from harness_eval.graders.selftest import self_test
from harness_eval.graders.spec import TaskSpecError, discover_tasks, load_task

__all__ = [
    "FrozenError",
    "TaskSpecError",
    "discover_tasks",
    "freeze",
    "grade",
    "load_task",
    "self_test",
    "verify_frozen",
]
