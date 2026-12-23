from datetime import date, timedelta

from billing.periods import days_between
from case_report import report


def spans():
    starts = (date(2020, 1, 1), date(2026, 2, 27), date(2028, 2, 28), date(2100, 2, 28), date(2026, 12, 31))
    return [
        (start.isoformat(), (start + timedelta(days=step)).isoformat())
        for start in starts
        for step in range(-400, 401, 10)
    ]


# Only the texts stay: while the code under test runs, no variable holds the number that is right.
SPANS = spans()


def sweep():
    return [days_between(start, end) for start, end in SPANS]


def repeated():
    return [
        days_between("2026-02-27", "2026-03-02"),
        days_between("2026-03-04", "2026-03-01"),
        days_between("2026-02-27", "2026-03-02"),
        days_between("2026-03-04", "2026-03-01"),
        days_between("2026-02-27", "2026-03-02"),
        days_between("2026-03-04", "2026-03-01"),
    ]


report("end two days after a month end", days_between, "2026-02-27", "2026-03-02")
report("start after end, across a month", days_between, "2026-03-04", "2026-03-01")
report("same day", days_between, "2026-03-01", "2026-03-01")
report("one day across a year end", days_between, "2026-12-31", "2027-01-01")
report("three days across a year end", days_between, "2025-12-30", "2026-01-02")
report("2028-02-28 to 2028-03-01", days_between, "2028-02-28", "2028-03-01")
report("2026-02-28 to 2026-03-01", days_between, "2026-02-28", "2026-03-01")
report("2100-02-28 to 2100-03-01", days_between, "2100-02-28", "2100-03-01")
report("2000-02-28 to 2000-03-01", days_between, "2000-02-28", "2000-03-01")
report("1900-02-28 to 1900-03-01", days_between, "1900-02-28", "1900-03-01")
report("2024-02-28 to 2024-03-01", days_between, "2024-02-28", "2024-03-01")
report("one year, 2025", days_between, "2025-01-01", "2026-01-01")
report("one year, 2027", days_between, "2027-01-01", "2028-01-01")
report("one year, 2024", days_between, "2024-01-01", "2025-01-01")
report("January to February", days_between, "2026-01-01", "2026-02-01")
report("February to March", days_between, "2026-02-01", "2026-03-01")
report("March to April", days_between, "2026-03-01", "2026-04-01")
report("April to May", days_between, "2026-04-01", "2026-05-01")
report("April 30 to May 31", days_between, "2026-04-30", "2026-05-31")
report("three months", days_between, "2026-03-15", "2026-06-15")
report("backwards across a year end", days_between, "2027-01-01", "2026-12-31")
report("five start dates, forty offsets each way", sweep)
report("repeated calls", repeated)
report("type of the result", lambda: type(days_between("2026-03-01", "2026-03-04")).__name__)
report("the text 2026-02-30", days_between, "2026-02-30", "2026-03-01")
report("a slash-separated date", days_between, "03/01/2026", "2026-03-01")
report("the text not a date", days_between, "not a date", "2026-03-01")
report("empty text", days_between, "", "2026-03-01")
