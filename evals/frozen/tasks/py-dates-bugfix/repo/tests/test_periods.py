import unittest

from billing.periods import days_between


class DatesTest(unittest.TestCase):
    def test_same_month(self):
        self.assertEqual(days_between("2026-03-01", "2026-03-04"), 3)
