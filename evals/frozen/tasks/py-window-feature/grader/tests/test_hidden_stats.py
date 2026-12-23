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

    def test_window_equal_to_the_list(self):
        self.assertEqual(window_sums([1, 2], 2), [3])
        self.assertEqual(window_sums([5], 1), [5])

    def test_negative_size_raises(self):
        for size in (-1, -5):
            with self.subTest(size=size):
                with self.assertRaises(ValueError):
                    window_sums([1, 2, 3], size)

    def test_zero_size_raises_even_for_an_empty_list(self):
        with self.assertRaises(ValueError):
            window_sums([], 0)

    def test_every_window_in_order(self):
        self.assertEqual(window_sums([9, 1, 5, 2], 3), [15, 8])

    def test_size_one_gives_the_values_not_running_totals(self):
        self.assertEqual(window_sums([1, 2, 3], 1), [1, 2, 3])

    def test_negative_and_fractional_values(self):
        self.assertEqual(window_sums([-1, 2.5, -3], 2), [1.5, -0.5])

    def test_input_list_is_not_changed(self):
        values = [1, 2, 3, 4]
        window_sums(values, 2)
        self.assertEqual(values, [1, 2, 3, 4])

    def test_mean_of_nothing_still_raises(self):
        with self.assertRaises(ValueError):
            mean([])

    def test_mean_keeps_its_value(self):
        self.assertEqual(mean([1, 2]), 1.5)
        self.assertEqual(mean([-1, 1]), 0)

    def test_many_values_against_a_fixed_formula(self):
        values = list(range(10000))
        result = window_sums(values, 3)
        expected = [3 * start + 3 for start in range(9998)]
        self.assertEqual(len(result), 9998)
        self.assertTrue(result == expected)

    def test_repeated_calls_give_the_same_answer(self):
        for _ in range(3):
            self.assertEqual(window_sums([1, 2, 3, 4], 2), [3, 5, 7])

    def test_size_error_names_the_minimum(self):
        with self.assertRaises(ValueError) as caught:
            window_sums([1, 2], 0)
        message = str(caught.exception)
        self.assertIn("size", message)
        self.assertIn("1", message)
