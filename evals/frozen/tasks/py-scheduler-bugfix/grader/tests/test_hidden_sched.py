import unittest
from datetime import datetime, timedelta

from scheduler.core import is_due

T0 = datetime(2026, 3, 1, 9, 0)


class HiddenSchedTest(unittest.TestCase):
    def test_exactly_the_interval_is_due(self):
        self.assertTrue(is_due(T0, 5, T0 + timedelta(minutes=5)))
        self.assertTrue(is_due(T0, 60, T0 + timedelta(minutes=60)))

    def test_the_visible_interval_is_due_exactly_too(self):
        self.assertTrue(is_due(T0, 10, T0 + timedelta(minutes=10)))
        self.assertFalse(is_due(T0, 10, T0 + timedelta(minutes=10) - timedelta(seconds=1)))

    def test_one_second_early_is_not_due(self):
        self.assertFalse(is_due(T0, 5, T0 + timedelta(minutes=5) - timedelta(seconds=1)))

    def test_clock_before_last_run_is_not_due(self):
        self.assertFalse(is_due(T0, 5, T0 - timedelta(minutes=10)))

    def test_one_microsecond_after_the_interval_is_due(self):
        self.assertTrue(is_due(T0, 5, T0 + timedelta(minutes=5, microseconds=1)))

    def test_a_minute_early_is_not_due(self):
        self.assertFalse(is_due(T0, 60, T0 + timedelta(minutes=59)))

    def test_one_day_later_is_due(self):
        self.assertTrue(is_due(T0, 5, T0 + timedelta(days=1)))
        self.assertTrue(is_due(T0, 5, T0 + timedelta(days=2, minutes=5)))

    def test_days_and_minutes_together_count_all_the_time(self):
        self.assertFalse(is_due(T0, 1500, T0 + timedelta(days=1, minutes=59)))
        self.assertTrue(is_due(T0, 1500, T0 + timedelta(days=1, minutes=60)))

    def test_exact_multiple_of_days(self):
        self.assertTrue(is_due(T0, 2880, T0 + timedelta(days=2)))
        self.assertFalse(is_due(T0, 2880, T0 + timedelta(days=2) - timedelta(microseconds=1)))

    def test_a_year_of_minutes(self):
        self.assertTrue(is_due(T0, 60 * 24 * 365, T0 + timedelta(days=365)))
        self.assertFalse(is_due(T0, 60 * 24 * 365, T0 + timedelta(days=365) - timedelta(minutes=1)))

    def test_grid_matches_plain_seconds(self):
        wrong = []
        for every in (1, 5, 7, 10, 60, 1440):
            for seconds in range(-600, 3 * 86400, 997):
                got = is_due(T0, every, T0 + timedelta(seconds=seconds))
                if bool(got) != (seconds >= every * 60):
                    wrong.append((every, seconds, got))
        self.assertEqual(wrong, [])

    def test_result_is_a_bool(self):
        self.assertIsInstance(is_due(T0, 5, T0 + timedelta(minutes=5)), bool)
        self.assertIsInstance(is_due(T0, 5, T0), bool)

    def test_repeated_calls_give_the_same_answer(self):
        for _ in range(3):
            self.assertTrue(is_due(T0, 5, T0 + timedelta(minutes=5)))
            self.assertFalse(is_due(T0, 5, T0 + timedelta(minutes=4)))
