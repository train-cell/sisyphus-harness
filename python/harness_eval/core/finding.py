"""What the judge says about a change: each check with its reason, and what nobody could judge."""

from __future__ import annotations

from collections.abc import Collection, Iterable
from dataclasses import dataclass, field
from typing import Any, Final

from harness_eval.core.known import Known
from harness_eval.core.person import Hides

MOST_NAMED: Final = 5
# So many tests that nobody could judge a receipt names. Their number stands beside them.
MOST_NOT_JUDGED: Final = 200
MOST_NOT_NOTICED: Final = 200
LONGEST_NAME: Final = 300


@dataclass
class Finding:
    """`base` is the commit that the change was judged on. `not_judged` are the tests that cannot
    work here, on the base as little as on the change, and `not_run` the languages whose tests
    nobody has started, with the number of their files. `not_noticed` are the places in the new
    lines about which no new test asks, also in a change that is good. `known` are those that only
    old tests ask about."""

    base: str = ""
    checks: list[dict[str, Any]] = field(default_factory=list)
    negative_total: int = 0
    negative_refused: int = 0
    not_judged: set[str] = field(default_factory=set)
    not_run: dict[str, int] = field(default_factory=dict)
    not_noticed: list[str] = field(default_factory=list)
    known: Known = field(default_factory=Known)

    def add(self, name: str, wrong: Iterable[str] = (), code: str = "") -> bool:
        # The contract of the receipt has no hyphen in the name of a check, and our steps have some.
        check_id = name.replace("-", "_")
        named = list(wrong)
        more = f" and {len(named) - MOST_NAMED} more" if len(named) > MOST_NAMED else ""
        check: dict[str, Any] = {
            "id": check_id,
            "ok": not named,
            "detail": "; ".join(named[:MOST_NAMED]) + more,
        }
        if named:
            check["code"] = code or f"ERR_CORE_{check_id.upper()}"
        self.checks.append(check)
        return not named

    @property
    def is_good(self) -> bool:
        return all(check["ok"] for check in self.checks)

    def answer(self, hide: Hides) -> dict[str, Any]:
        """For the kernel. `hide` takes the words of the person out of a text."""
        return {
            "base_commit": self.base,
            "checks": [{**check, "detail": hide(check["detail"])} for check in self.checks],
            "negative_total": self.negative_total,
            "negative_refused": self.negative_refused,
            "not_judged": len(self.not_judged),
            "not_judged_tests": _some(self.not_judged, hide),
            "not_noticed": [
                hide(one)[:LONGEST_NAME] for one in self.not_noticed[:MOST_NOT_NOTICED]
            ],
            "known_before": self.known.answer(hide),
            "not_run": [
                {"language": language, "files": count}
                for language, count in sorted(self.not_run.items())
            ],
        }


def _some(names: Collection[str], hide: Hides) -> list[str]:
    return [hide(name)[:LONGEST_NAME] for name in sorted(names)[:MOST_NOT_JUDGED]]
