import unittest

from stats.core import mean, window_sums


class HiddenStatsTest(unittest.TestCase):
    def test_windows(self):
        self.assertEqual(window_sums([1, 2, 3, 4], 2), [3, 5, 7])
        self.assertEqual(window_sums([1, 2, 3, 4], 3), [6, 9])

    def test_window_larger_than_list(self):
        self.assertEqual(window_sums([1, 2], 3), [])
        self.assertEqual(window_sums([], 1), [])

    def test_size_must_be_positive(self):
        with self.assertRaises(ValueError):
            window_sums([1], 0)

    def test_mean_still_works(self):
        self.assertEqual(mean([2, 4]), 3)
