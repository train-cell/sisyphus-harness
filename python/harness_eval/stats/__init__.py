"""Statistics of the arena (Ring 0, plan §11.4): is a candidate better, worse or undecided?

`evaluate(rows, plan)` is the whole interface. The rows are attempts, the plan is what was declared
before the run, and `verdict.py` is the one place where a verdict is made.
"""

from harness_eval.stats.errors import StatsError
from harness_eval.stats.evaluate import Evaluation, evaluate
from harness_eval.stats.plan import Claim, ComparisonPlan, Metric, pairs_needed
from harness_eval.stats.result import (
    ArmSummary,
    Comparison,
    Effect,
    NoiseBand,
    Place,
    Problem,
    RatioResult,
    Reason,
    ValueSummary,
)
from harness_eval.stats.rows import AttemptRow

__all__ = [
    "ArmSummary",
    "AttemptRow",
    "Claim",
    "Comparison",
    "ComparisonPlan",
    "Effect",
    "Evaluation",
    "Metric",
    "NoiseBand",
    "Place",
    "Problem",
    "RatioResult",
    "Reason",
    "StatsError",
    "ValueSummary",
    "evaluate",
    "pairs_needed",
]
