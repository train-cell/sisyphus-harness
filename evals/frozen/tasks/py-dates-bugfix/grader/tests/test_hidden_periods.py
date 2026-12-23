import unittest

from billing.periods import days_between


def _days_from_civil(year, month, day):
    """Days since 1970-01-01 for a calendar date, by a fixed formula (no date arithmetic)."""
    y = year - (1 if month <= 2 else 0)
    era = y // 400
    yoe = y - era * 400
    mp = (month + 9) % 12
    doy = (153 * mp + 2) // 5 + day - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def _civil_from_days(days):
    """The calendar date (year, month, day) that is `days` after 1970-01-01."""
    z = days + 719468
    era = z // 146097
    doe = z - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    year = yoe + era * 400
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    day = doy - (153 * mp + 2) // 5 + 1
    month = mp + 3 if mp < 10 else mp - 9
    return (year + (1 if month <= 2 else 0), month, day)


def _iso(days):
    year, month, day = _civil_from_days(days)
    return f"{year:04d}-{month:02d}-{day:02d}"


class HiddenDatesTest(unittest.TestCase):
    def test_across_a_month_end(self):
        self.assertEqual(days_between("2026-02-27", "2026-03-02"), 3)

    def test_backwards_is_negative(self):
        self.assertEqual(days_between("2026-03-04", "2026-03-01"), -3)

    def test_same_day(self):
        self.assertEqual(days_between("2026-03-01", "2026-03-01"), 0)

    def test_across_a_year_end(self):
        self.assertEqual(days_between("2026-12-31", "2027-01-01"), 1)
        self.assertEqual(days_between("2025-12-30", "2026-01-02"), 3)

    def test_leap_day(self):
        self.assertEqual(days_between("2028-02-28", "2028-03-01"), 2)
        self.assertEqual(days_between("2026-02-28", "2026-03-01"), 1)

    def test_century_years(self):
        self.assertEqual(days_between("2100-02-28", "2100-03-01"), 1)
        self.assertEqual(days_between("2000-02-28", "2000-03-01"), 2)

    def test_whole_years(self):
        self.assertEqual(days_between("2025-01-01", "2026-01-01"), 365)
        self.assertEqual(days_between("2027-01-01", "2028-01-01"), 365)
        self.assertEqual(days_between("2024-01-01", "2025-01-01"), 366)

    def test_each_month_length(self):
        self.assertEqual(days_between("2026-01-01", "2026-02-01"), 31)
        self.assertEqual(days_between("2026-02-01", "2026-03-01"), 28)
        self.assertEqual(days_between("2026-03-01", "2026-04-01"), 31)
        self.assertEqual(days_between("2026-04-01", "2026-05-01"), 30)
        self.assertEqual(days_between("2026-04-30", "2026-05-31"), 31)

    def test_several_months_in_one_year(self):
        self.assertEqual(days_between("2026-03-15", "2026-06-15"), 92)

    def test_backwards_across_a_year_end(self):
        self.assertEqual(days_between("2027-01-01", "2026-12-31"), -1)

    def test_many_pairs_against_a_fixed_day_count(self):
        wrong = []
        for start_day in (_days_from_civil(2020, 1, 1), _days_from_civil(2026, 2, 27),
                          _days_from_civil(2028, 2, 28), _days_from_civil(2100, 2, 28),
                          _days_from_civil(2026, 12, 31)):
            for offset in range(-400, 401, 10):
                start, end = _iso(start_day), _iso(start_day + offset)
                if days_between(start, end) != offset:
                    wrong.append((start, end, days_between(start, end), offset))
        self.assertEqual(wrong, [])

    def test_fixed_day_count_matches_known_dates(self):
        self.assertEqual(_days_from_civil(1970, 1, 1), 0)
        self.assertEqual(_days_from_civil(2026, 1, 1), 20454)
        self.assertEqual(_civil_from_days(20454), (2026, 1, 1))

    def test_result_is_an_int(self):
        self.assertIsInstance(days_between("2026-03-01", "2026-03-04"), int)

    def test_invalid_dates_raise(self):
        for bad in ("2026-02-30", "03/01/2026", "not a date", ""):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    days_between(bad, "2026-03-01")

    def test_repeated_calls_keep_no_state(self):
        for _ in range(3):
            self.assertEqual(days_between("2026-02-27", "2026-03-02"), 3)
            self.assertEqual(days_between("2026-03-04", "2026-03-01"), -3)
