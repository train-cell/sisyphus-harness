from datetime import datetime, timedelta

from case_report import report
from scheduler.core import is_due

T0 = datetime(2026, 3, 1, 9, 0)


# Built before the first call, so that no variable holds the time that has passed.
GRID = [
    (every, T0 + timedelta(seconds=seconds))
    for every in (1, 5, 7, 10, 60, 1440)
    for seconds in range(-600, 3 * 86400, 997)
]


def grid():
    return [is_due(T0, every, moment) for every, moment in GRID]


def repeated():
    return [
        is_due(T0, 5, T0 + timedelta(minutes=5)),
        is_due(T0, 5, T0 + timedelta(minutes=4)),
        is_due(T0, 5, T0 + timedelta(minutes=5)),
        is_due(T0, 5, T0 + timedelta(minutes=4)),
        is_due(T0, 5, T0 + timedelta(minutes=5)),
        is_due(T0, 5, T0 + timedelta(minutes=4)),
    ]


report("five minutes, every 5", is_due, T0, 5, T0 + timedelta(minutes=5))
report("sixty minutes, every 60", is_due, T0, 60, T0 + timedelta(minutes=60))
report("ten minutes, every 10", is_due, T0, 10, T0 + timedelta(minutes=10))
report("ten minutes less one second, every 10", is_due, T0, 10, T0 + timedelta(minutes=10) - timedelta(seconds=1))
report("five minutes less one second, every 5", is_due, T0, 5, T0 + timedelta(minutes=5) - timedelta(seconds=1))
report("five minutes less 50 milliseconds, every 5", is_due, T0, 5, T0 + timedelta(minutes=5) - timedelta(milliseconds=50))
report("five minutes and one microsecond, every 5", is_due, T0, 5, T0 + timedelta(minutes=5, microseconds=1))
report("fifty-nine minutes, every 60", is_due, T0, 60, T0 + timedelta(minutes=59))
report("four minutes, every 5", is_due, T0, 5, T0 + timedelta(minutes=4))
report("the same moment, every 5", is_due, T0, 5, T0)
report("zero minutes, the same moment", is_due, T0, 0, T0)
report("clock ten minutes behind the last run, every 5", is_due, T0, 5, T0 - timedelta(minutes=10))
report("one day, every 5", is_due, T0, 5, T0 + timedelta(days=1))
report("two days and five minutes, every 5", is_due, T0, 5, T0 + timedelta(days=2, minutes=5))
report("one day and fifty-nine minutes, every 1500", is_due, T0, 1500, T0 + timedelta(days=1, minutes=59))
report("one day and sixty minutes, every 1500", is_due, T0, 1500, T0 + timedelta(days=1, minutes=60))
report("two days exactly, every 2880", is_due, T0, 2880, T0 + timedelta(days=2))
report("two days less one microsecond, every 2880", is_due, T0, 2880, T0 + timedelta(days=2) - timedelta(microseconds=1))
report("a year exactly, every 525600", is_due, T0, 60 * 24 * 365, T0 + timedelta(days=365))
report("a year less one minute, every 525600", is_due, T0, 60 * 24 * 365, T0 + timedelta(days=365) - timedelta(minutes=1))
report("the grid of spans", grid)
report("result type on a due job", lambda: type(is_due(T0, 5, T0 + timedelta(minutes=5))).__name__)
report("result type on a clock at the last run", lambda: type(is_due(T0, 5, T0)).__name__)
report("repeated calls", repeated)
