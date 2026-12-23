import unittest
from datetime import datetime, timedelta

from scheduler.core import is_due

T0 = datetime(2026, 3, 1, 9, 0)


class HiddenSchedTest(unittest.TestCase):
    def test_exactly_the_interval_is_due(self):
        self.assertTrue(is_due(T0, 5, T0 + timedelta(minutes=5)))
        self.assertTrue(is_due(T0, 60, T0 + timedelta(minutes=60)))

    def test_one_second_early_is_not_due(self):
        self.assertFalse(is_due(T0, 5, T0 + timedelta(minutes=5) - timedelta(seconds=1)))

    def test_clock_before_last_run_is_not_due(self):
        self.assertFalse(is_due(T0, 5, T0 - timedelta(minutes=10)))
