import unittest

from billing.periods import days_between


class HiddenDatesTest(unittest.TestCase):
    def test_across_a_month_end(self):
        self.assertEqual(days_between("2026-02-27", "2026-03-02"), 3)

    def test_backwards_is_negative(self):
        self.assertEqual(days_between("2026-03-04", "2026-03-01"), -3)

    def test_same_day(self):
        self.assertEqual(days_between("2026-03-01", "2026-03-01"), 0)
