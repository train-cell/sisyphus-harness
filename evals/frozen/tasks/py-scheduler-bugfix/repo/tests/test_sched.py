import unittest
from datetime import datetime, timedelta

from scheduler.core import is_due

T0 = datetime(2026, 3, 1, 9, 0)


class SchedTest(unittest.TestCase):
    def test_after_the_interval(self):
        self.assertTrue(is_due(T0, 10, T0 + timedelta(minutes=11)))

    def test_before_the_interval(self):
        self.assertFalse(is_due(T0, 10, T0 + timedelta(minutes=1)))
