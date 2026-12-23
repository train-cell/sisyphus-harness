"""What a reader has to know who sees nothing but one verdict (plan §11.3, §11.4, D17).

A remark decides nothing. It says how far the verdict reaches, and it is there whatever the verdict
is, so a report prints the remarks next to it every time.
"""

from __future__ import annotations

from harness_eval.stats.plan import ComparisonPlan, Metric
from harness_eval.stats.result import NoiseBand, Reason


def remarks_for(plan: ComparisonPlan, families: int, band: NoiseBand) -> tuple[Reason, ...]:
    found = []
    if plan.money_unknown:
        text = "cost in money unknown, as the plan declares. That does not mean free"
        if plan.primary is Metric.SUCCESS:
            text += "; tokens and time together guard the claim in its place"
        found.append(Reason("money-unknown", text))
    if plan.judged:
        names = " and ".join(plan.judged)
        text = (
            f"what is said about {names} holds only where every attempt is stopped at "
            f"{plan.limit:g} times the typical value of its task. Where nobody stops it, a rare "
            'expensive kind of task stays unseen, and most claims of "cheaper" can be false'
        )
        found.append(Reason("only-with-the-limit", text))
    text = (
        f"the {families} task families count as a random draw from the work that is meant. About "
        "other work this says nothing"
    )
    found.append(Reason("only-for-such-tasks", text))
    width = band.success if plan.primary is Metric.SUCCESS else band.ratios.get(plan.primary)
    if width == (0.0 if plan.primary is Metric.SUCCESS else 1.0):
        text = (
            f"two runs of the same arm did not differ in {plan.primary}. That can be luck and is "
            "no proof that there is no noise, so only the bounds of the claim count"
        )
        found.append(Reason("noise-band-without-width", text))
    return tuple(found)
