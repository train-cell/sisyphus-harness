"""Statistics of the arena (Ring 0, plan §11.4): is a candidate better, worse or undecided?

`evaluate(rows, plan)` is the whole interface. The rows are attempts, the plan is what was declared
before the run, and `verdict.py` is the one place where a verdict is made. `from_suites` reads the
facts of the tasks from their manifests, and `typical_values` the usual cost of each task from an
earlier run.
"""

from harness_eval.stats.errors import StatsError
from harness_eval.stats.evaluate import Evaluation, evaluate
from harness_eval.stats.facts import Suite, TaskFacts, Typical, from_suites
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
    RunUsed,
    ValueSummary,
)
from harness_eval.stats.rows import AttemptRow
from harness_eval.stats.typical import typical_values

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
    "RunUsed",
    "StatsError",
    "Suite",
    "TaskFacts",
    "Typical",
    "ValueSummary",
    "evaluate",
    "from_suites",
    "pairs_needed",
    "typical_values",
]
