"""Every number of the report is computed again from the stored attempts, in another way (R27).

The test walks through the report and crosses out each number after it was found right. At the end
no digit may be left. A number that somebody adds to the report without a check fails here.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections import Counter
from collections.abc import Callable

import pytest
from tests.harness_eval.report.recount import CAUTION, LUCK, Recount, Row
from tests.harness_eval.report.report_kit import REPO, REPORT, STORED

ARMS = ("baseline", "baseline-again", "equal", "cheaper", "worse")
CANDIDATES = ARMS[2:]
METRICS = ("tokens", "cost")
NUMBER = r"([+-]?[\d,]+(?:\.\d+)?)"
CELL = rf" \| {NUMBER}"  # one cell of a table with a number in it
DIGEST = r"`([0-9a-f]{64})`"


@pytest.fixture(scope="module")
def recount() -> Recount:
    return Recount(STORED)


class Text:
    """What is left of the report. `take` finds a sentence, hands out its numbers and crosses it
    out, so nothing is counted as checked twice."""

    def __init__(self, text: str) -> None:
        self.left = text

    def take(self, pattern: str, times: int = 1) -> list[tuple[str, ...]]:
        found = list(re.finditer(pattern, self.left, flags=re.MULTILINE))
        assert len(found) == times, f"{pattern!r} is there {len(found)} times and not {times}"
        self.left = re.sub(pattern, "(checked)", self.left, flags=re.MULTILINE)
        return [match.groups() for match in found]

    def numbers(self, pattern: str) -> list[float]:
        return [number(text) for text in self.take(pattern)[0]]


def number(text: str) -> float:
    return float(text.replace(",", ""))


def close(shown: str, value: float, digits: int) -> bool:
    """Rounded to so many digits, it is the number that is shown."""
    assert len(shown.partition(".")[2]) == digits, shown
    return abs(number(shown) - value) <= 0.500001 / math.pow(10, digits)


def section(text: str, head: str) -> tuple[str, str, str]:
    """The text before a section, the section, and the text after it."""
    start = text.index(f"\n{head}")
    end = min(at for at in (text.find(f"\n{h} ", start + 1) for h in ("##", "###")) if at > 0)
    return text[:start], text[start:end], text[end:]


def test_every_number_of_the_report_is_right(recount: Recount) -> None:
    whole = REPORT.read_text(encoding="utf-8")
    left = []
    for candidate in CANDIDATES:
        before, part, after = section(whole, f"### `{candidate}` against")
        text = Text(part)
        check_comparison(text, recount, candidate)
        left.append(text.left)
        whole = before + after
    text = Text(whole)
    for check in (
        check_the_head,
        check_the_band,
        check_the_arms,
        check_the_limits,
        check_the_tasks,
        check_the_method,
        check_this_run,
    ):
        check(text, recount)
    for remaining in (*left, text.left):
        assert not re.findall(r".{0,40}\d.{0,40}", remaining)


def check_the_head(text: Text, recount: Recount) -> None:
    rows = [*recount.earlier, *recount.main]
    walls = Counter(row["isolation"] for row in rows)
    assert set(walls) == {"macos-sandbox-exec", None}
    shown = text.numbers(rf"`macos-sandbox-exec` in {NUMBER} of {NUMBER} attempts\. In {NUMBER} ")
    assert shown == [walls["macos-sandbox-exec"], len(rows), walls[None]]
    for arm in ARMS:
        profile = recount.record["profiles"][arm]
        never, chance, work = text.numbers(
            rf"^\| `{arm}` \| [a-z ,]+ \| {NUMBER}% \| {NUMBER}% \| {NUMBER} \| [a-z*]* \|$"
        )
        assert [never / 100, chance / 100, work] == pytest.approx(
            [profile["unsolved"], profile["unsteady"], profile["work"]]
        )
    plan = recount.record["plan"]
    target, points = text.numbers(rf"task below {NUMBER} times .* at most {NUMBER} points fewer")
    assert (target, points / 100) == (plan["target"], plan["claim"]["margin"]) == (1.0, 0.1)
    assert text.numbers(rf"each of them alone holds with {NUMBER}% confidence") == [95]


def check_comparison(text: Text, recount: Recount, arm: str) -> None:
    check_effects(text, recount, arm)
    check_counts(text, recount, arm)
    check_reasons(text, recount, arm)
    limit, families = text.numbers(
        rf"stopped at {NUMBER} times the typical value(?:.|\n)*the {NUMBER} task families count"
    )
    assert (limit, families) == (2, 30)
    [(largest, allowed)] = text.take(
        rf"this arm used {NUMBER} times the typical tokens of its task, and {NUMBER} times is"
    )
    most = max(
        recount.value(row, "tokens") / recount.typical(row["task"], "tokens")
        for row in recount.of(arm)
    )
    assert close(largest, most, 2)
    assert number(allowed) == 2


def check_effects(text: Text, recount: Recount, arm: str) -> None:
    [shown] = text.take(rf"^\| Solved, .* \| {NUMBER} \| {NUMBER} \| {NUMBER} \|$")
    more = recount.success(arm, better=True)
    fewer = recount.success(arm, better=False)
    assert close(shown[0], 100 * more.estimate, 1)
    assert more.is_met(number(shown[1]) / 100, 0.0005)
    assert fewer.is_met(-number(shown[2]) / 100, 0.0005)
    for metric in METRICS:
        name = metric.capitalize()
        [shown] = text.take(rf"^\| {name} per solved .* \| {NUMBER} \| {NUMBER} \| {NUMBER} \|$")
        assert close(shown[0], recount.ratio(arm, metric, recount.typical), 3)
        lower, upper = number(shown[1]), number(shown[2])
        dearer = recount.saving(arm, metric, cheaper=False)
        cheaper = recount.saving(arm, metric, cheaper=True)
        assert dearer.is_met(math.log(lower), 0.0005 / lower)
        assert cheaper.is_met(-math.log(upper), 0.0005 / upper)
        for what, value in (
            ("plain totals", recount.per_solved(arm, metric)),
            ("in units of the second run", recount.ratio(arm, metric, recount.today)),
            ("usual task", recount.geometric(arm, metric)),
        ):
            [(seen,)] = text.take(rf"^\| {name}, {what}.* \| {NUMBER} \|  \|  \|$")
            if what == "plain totals":
                value /= recount.per_solved("baseline", metric)
            assert close(seen, value, 3), (arm, metric, what)


def check_counts(text: Text, recount: Recount, arm: str) -> None:
    shares = [
        recount.solved(arm, task) - recount.solved("baseline", task) for task in recount.family
    ]
    found = text.numbers(
        rf"^{NUMBER} pairs .* from {NUMBER} tasks in {NUMBER} families, {NUMBER} repetitions\. "
        rf"Tasks that `{arm}` solved more often: {NUMBER}, less often: {NUMBER}, equally often: "
        rf"{NUMBER}\. The claim needs {NUMBER} pairs and at least {NUMBER} families\."
    )
    # The least number of families in which a loss of 10% of them does not stay unseen.
    least = next(count for count in range(1, 1000) if 0.9**count <= 0.05)
    assert found == [
        len(recount.of(arm)),
        len(recount.family),
        len(set(recount.family.values())),
        recount.repetitions,
        sum(share > 0 for share in shares),
        sum(share < 0 for share in shares),
        sum(share == 0 for share in shares),
        125,
        least,
    ]
    [(chance, certain, candidates, corrected, level)] = text.take(
        rf"the claim is false is {NUMBER}, or {NUMBER} when .* for {NUMBER} candidates it is "
        rf"{NUMBER}, and at most {NUMBER} is"
    )
    assert (number(certain), number(candidates), number(level)) == (1, 3, 0.05)
    expected = chance_of(recount, arm)
    if expected is None:
        assert number(chance) == number(corrected) == 1
    else:
        assert expected - LUCK <= number(chance) <= expected + LUCK + CAUTION
        # The only candidate with a chance below 1, so the smallest of three.
        assert abs(number(corrected) - min(1, 3 * number(chance))) <= 0.0002


def chance_of(recount: Recount, arm: str) -> float | None:
    """The chance of the weakest part of the claim, or None when the gain is inside the noise."""
    saving = recount.saving(arm, "tokens", cheaper=True)
    if saving.estimate <= recount.band("tokens"):
        return None
    not_worse = recount.success(arm, better=True).share_at_most(-0.10)
    return max(not_worse, saving.share_at_most(0.0))


def check_reasons(text: Text, recount: Recount, arm: str) -> None:
    """The same numbers inside sentences. Each sentence that is there has a check, and a sentence
    that nobody knows leaves its digits behind."""
    success = recount.success(arm, better=True)
    fewer = recount.success(arm, better=False)
    saving = recount.saving(arm, "tokens", cheaper=True)

    def loss(shown: str) -> bool:
        return success.is_met(-number(shown) / 100, 0.0005)

    def upper(shown: str) -> bool:
        return saving.is_met(-math.log(number(shown)), 0.0005 / number(shown))

    def fewer_solved(shown: str) -> bool:
        return fewer.is_met(number(shown) / 100, 0.0005)

    def totals(shown: str) -> bool:
        ours, theirs = (recount.per_solved(name, "tokens") for name in (arm, "baseline"))
        return close(shown, ours / theirs, 3)

    def today(shown: str) -> bool:
        return close(shown, recount.ratio(arm, "tokens", recount.today), 3)

    def chance(shown: str) -> bool:
        expected = chance_of(recount, arm)
        assert expected is not None
        return expected - LUCK <= number(shown) <= expected + LUCK + CAUTION

    def corrected(shown: str) -> bool:
        expected = chance_of(recount, arm)
        assert expected is not None
        return 3 * (expected - LUCK) <= number(shown) <= 3 * (expected + LUCK + CAUTION)

    def exactly(value: float) -> Callable[[str], bool]:
        return lambda shown: number(shown) == value

    known: tuple[tuple[str, tuple[Callable[[str], bool], ...]], ...] = (
        (
            rf"^- `several-candidates`: the chance {NUMBER} is {NUMBER} after the correction for "
            rf"{NUMBER} declared candidates, and {NUMBER} is needed\.$",
            (chance, corrected, exactly(3), exactly(0.05)),
        ),
        (
            rf"^- `not-worse-proven`: a loss of more than {NUMBER} points is excluded, and "
            rf"{NUMBER} points are allowed\.$",
            (loss, exactly(10)),
        ),
        (
            rf"^- `loss-not-excluded`: only a loss of more than {NUMBER} points is excluded, and "
            rf"{NUMBER} points is the margin; that needs at least {NUMBER} families, and more when "
            r"some are lost\.$",
            (loss, exactly(10), exactly(29)),
        ),
        (
            rf"^- `gain-(?:not-)?proven`: the upper bound of the tokens per solved task is "
            rf"{NUMBER}, and {NUMBER} is allowed\.$",
            (upper, exactly(1)),
        ),
        (rf"^- `loss-proven`: at least {NUMBER} points fewer are solved\.$", (fewer_solved,)),
        (
            rf"^- `totals-disagree`: all attempts together cost {NUMBER} times as much tokens per "
            rf"solved task, and {NUMBER} is allowed\.$",
            (totals, exactly(1)),
        ),
        (
            r"^- `todays-units-disagree`: in units of what the second run of the baseline needed "
            rf"today, it is {NUMBER} times as much tokens per solved task, and {NUMBER} is "
            r"allowed\.$",
            (today, exactly(1)),
        ),
    )
    for pattern, checks in known:
        if not re.search(pattern, text.left, flags=re.MULTILINE):
            continue
        [shown] = text.take(pattern)
        for value, check in zip(shown, checks, strict=True):
            assert check(value), (arm, pattern, value)


def check_the_band(text: Text, recount: Recount) -> None:
    [(points,)] = text.take(rf"^\| Solved, in points \| {NUMBER} \|$")
    assert close(points, 100 * recount.band(None), 1)
    for metric in METRICS:
        [(factor,)] = text.take(
            rf"^\| {metric.capitalize()} per solved task, factor \| {NUMBER} \|$"
        )
        assert close(factor, math.exp(recount.band(metric)), 3)


def check_the_arms(text: Text, recount: Recount) -> None:
    for arm in ARMS:
        rows = recount.of(arm)
        outcomes = Counter(row["outcome"] for row in rows)
        shown = text.numbers(rf"^\| `{arm}`{CELL * 6} \|$")
        names = ("solved", "failed", "timeout", "crashed")
        assert shown == [len(rows), *(outcomes[name] for name in names), 0]
    tables = text.left.index("| Tokens | Total |"), text.left.index("| Cost | Total |")
    tokens = Text(text.left[tables[0] : tables[1]])
    cost = Text(text.left[tables[1] :])
    for metric, part, digits in (("tokens", tokens, None), ("cost", cost, 4)):
        for arm in ARMS:
            [found] = part.take(rf"^\| `{arm}`{CELL * 4} \|$")
            for cell, value in zip(
                found,
                (
                    recount.spent(arm, metric),
                    recount.per_solved(arm, metric),
                    recount.percentile(arm, metric, 50),
                    recount.percentile(arm, metric, 95),
                ),
                strict=True,
            ):
                places = len(cell.partition(".")[2]) if digits is None else digits
                assert close(cell, value, places), (arm, metric, cell)
                assert places or value == round(value)
    text.left = text.left[: tables[0]] + tokens.left + cost.left
    text.take(r"\| 95th percentile \|", times=2)


def check_the_limits(text: Text, recount: Recount) -> None:
    limits = [limit for run in recount.record["runs"][2:] for limit in run["limits"].values()]
    seconds = {limit["time_limit_s"] for limit in limits}
    assert seconds == {30}
    slowest = max(row["wall_ms"] for row in recount.earlier)
    assert 2 * slowest < 30_000  # so the least limit of the task format holds for every task
    limit, attempts = text.numbers(rf"a limit of {NUMBER} times .* median of {NUMBER} attempts")
    assert (limit, attempts) == (2, 3)
    assert text.numbers(rf"stops an arm after {NUMBER} s\. .* never below {NUMBER} s,") == [30, 30]
    stopped = sum(row["outcome"] == "timeout" for row in recount.main)
    assert text.numbers(rf"Attempts that were stopped: {NUMBER}\.") == [stopped]
    above, unknown = text.numbers(
        rf"Attempts above it: {NUMBER}\. Attempts with unknown tokens: {NUMBER}\."
    )
    over = sum(
        recount.value(row, "tokens") > 2 * recount.typical(row["task"], "tokens")
        for row in recount.main
    )
    assert (above, unknown) == (over, sum(row["over_budget"] is None for row in recount.main))


def check_the_tasks(text: Text, recount: Recount) -> None:
    assert text.numbers(rf"how many of the {NUMBER} repetitions") == [recount.repetitions]
    limits = {
        task: limit["token_limit"]
        for run in recount.record["runs"][2:]
        for task, limit in run["limits"].items()
    }
    for task, family in recount.family.items():
        [(protected, *cells)] = text.take(rf"^\| `{task}` \| `{family}` \| (yes|){CELL * 7} \|$")
        assert (protected == "yes") == (task in recount.protected)
        typical, limit, *solved = map(number, cells)
        assert typical == recount.typical(task, "tokens")
        assert limit == limits[task] == math.floor(2 * typical)
        assert solved == [recount.solved(arm, task) for arm in ARMS]


def check_the_method(text: Text, recount: Recount) -> None:
    for name, suite in recount.record["suites"].items():
        [(tasks, families, protected, digest)] = text.take(
            rf"^\| `evals/{name}` \| {NUMBER} \| {NUMBER} \| {NUMBER} \| {DIGEST} \|$"
        )
        assert [number(tasks), number(families), number(protected)] == [
            len(suite["tasks"]),
            len({task["family"] for task in suite["tasks"]}),
            sum(task["protected"] for task in suite["tasks"]),
        ]
        assert digest == suite["sha256"]
    text.take(r"\| SHA-256 \|")
    [(judge,)] = text.take(rf"with that of the statistics: {DIGEST}")
    assert {run["judge_sha256"] for run in recount.record["runs"]} == {judge}
    assert text.numbers(rf"Seed of the order: {NUMBER}\.") == [recount.record["runs"][0]["seed"]]
    [(version,)] = text.take(r"stated version ([\d.]+) and")
    assert {arm["version"] for arm in recount.record["arms"].values()} == {version}
    [(scripts,)] = text.take(rf"scripts and their profiles: {DIGEST}")
    folder, covered = REPO / "evals" / "dev" / "arms", hashlib.sha256()
    for name in ("scripted.py", "profiles.json", "prices.json"):
        content = (folder / name).read_bytes()
        covered.update(name.encode() + b"\0" + str(len(content)).encode() + b"\0" + content)
    assert scripts == covered.hexdigest() == recount.record["arms_sha256"]
    [(day,)] = text.take(r"asks for them, (\d{4}-\d\d-\d\d)\.")
    assert day == json.loads((folder / "prices.json").read_text("utf-8"))["as_of"]
    level, draws, seed, form = text.numbers(
        rf"one-sided level {NUMBER}; {NUMBER} draws with the seed (\d+); version {NUMBER} of"
    )
    assert (level, draws, seed, form) == (0.05, 9_999, 20_261_223, 3)
    text.take(r"the product \(M1 and M2\)", times=2)  # names of milestones in the plan
    rows = [*recount.earlier, *recount.main]
    assert text.numbers(rf"This makes the {NUMBER} attempts again") == [len(rows)]
    for name, table in recount.tables.items():
        assert text.numbers(rf"{name}\.jsonl\) \| .* \| {NUMBER} \|$") == [len(table)]


def check_this_run(text: Text, recount: Recount) -> None:
    """The times and the digests of this one run, and the digests of what is stored."""
    runs = recount.record["runs"]
    clock = r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)"
    [(started, finished)] = text.take(rf"Made from {clock} to {clock}")
    assert (started, finished) == (runs[0]["started_utc"], runs[-1]["finished_utc"])
    assert started < finished
    computer = recount.record["computer"]
    [(machine, processors, memory, python, installed)] = text.take(
        rf"on Darwin (\w+) with {NUMBER} processors and {NUMBER} GiB, Python ([\d.]+) \({DIGEST}\)"
    )
    assert machine == computer["machine"]
    assert number(processors) == computer["processors"]
    assert number(memory) * 1024**3 == computer["memory_bytes"]
    assert python == recount.record["python_version"]
    assert installed == runs[0]["python_sha256"]
    [(middle,)] = text.take(rf"median attempt of the main run took {NUMBER} ms")
    assert number(middle) == pytest.approx(median([row["wall_ms"] for row in recount.main]))
    [(plan,)] = text.take(rf"The plan: {DIGEST}\.")
    assert {run["plan_sha256"] for run in runs} == {None, plan}
    for run in runs:
        [(journal,)] = text.take(rf"{run['part']} run on {run['suite']} {DIGEST}")
        assert journal == run["journal_sha256"]
    [(record,)] = text.take(rf"The stored record: {DIGEST}\.")
    assert record == hashlib.sha256((STORED / "record.json").read_bytes()).hexdigest()
    for run in runs:
        table = STORED / f"{run['part']}-{run['suite']}.jsonl"
        assert run["table_sha256"] == hashlib.sha256(table.read_bytes()).hexdigest()


def median(values: list[int]) -> float:
    ordered = sorted(values)
    middle = len(ordered) // 2
    return ordered[middle] if len(ordered) % 2 else sum(ordered[middle - 1 : middle + 1]) / 2


def test_the_second_way_notices_a_wrong_bound(recount: Recount) -> None:
    """Otherwise the check of the bounds would prove nothing. Three percent are enough to fail."""
    for arm in CANDIDATES:
        bound = recount.saving(arm, "tokens", cheaper=True)
        ordered = sorted(bound.draws)
        right = min(ordered[int(0.0475 * len(ordered))], bound.by_jackknife)
        assert bound.is_met(right, 0.0005)
        assert not bound.is_met(right + 0.03, 0.0005)
        assert not bound.is_met(right - 0.03, 0.0005)


def test_a_row_is_read_as_it_stands() -> None:
    row: Row = {
        "input_uncached_tokens": 700,
        "input_cached_tokens": 200,
        "output_tokens": 100,
        "cost_usd": 0.00244,
    }
    assert Recount.value(row, "tokens") == 1000
    assert Recount.value(row, "cost") == 0.00244
