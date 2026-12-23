import unittest

from billing.invoice import Line, invoice_total_cents
from billing.money import to_cents


def _mills_text(mills: int) -> str:
    """Text of an amount given in thousandths of a unit, such as -1234 for '-1.234'."""
    sign = "-" if mills < 0 else ""
    size = abs(mills)
    return f"{sign}{size // 1000}.{size % 1000:03d}"


def _expected_cents(mills: int) -> int:
    """Cents of an amount in thousandths: a tenth of a thousandth is a hundredth of a cent.

    Halves go away from zero, so the size is rounded up at five tenths and the sign comes back.
    """
    size = abs(mills)
    cents = (size + 5) // 10
    return -cents if mills < 0 else cents


class HiddenMoneyTest(unittest.TestCase):
    def test_half_cent_rounds_up(self):
        self.assertEqual(to_cents("0.125"), 13)
        self.assertEqual(to_cents("0.005"), 1)

    def test_half_is_not_rounded_to_even(self):
        self.assertEqual(to_cents("2.345"), 235)

    def test_one_cent(self):
        self.assertEqual(to_cents("0.01"), 1)

    def test_large_amount(self):
        self.assertEqual(to_cents("12345.675"), 1234568)

    def test_line_totals_use_rounded_cents(self):
        lines = [Line("a", "0.125", 2), Line("b", "1.005", 1)]
        self.assertEqual(invoice_total_cents(lines), 127)

    def test_negative_half_cent_rounds_away_from_zero(self):
        self.assertEqual(to_cents("-0.125"), -13)
        self.assertEqual(to_cents("-0.005"), -1)
        self.assertEqual(to_cents("-2.345"), -235)
        self.assertEqual(to_cents("-12345.675"), -1234568)

    def test_below_half_rounds_down_both_signs(self):
        self.assertEqual(to_cents("0.124"), 12)
        self.assertEqual(to_cents("0.1249"), 12)
        self.assertEqual(to_cents("2.344"), 234)
        self.assertEqual(to_cents("-0.124"), -12)

    def test_above_half_rounds_up_both_signs(self):
        self.assertEqual(to_cents("0.126"), 13)
        self.assertEqual(to_cents("0.1251"), 13)
        self.assertEqual(to_cents("-0.126"), -13)

    def test_every_tie_position_rounds_away_not_to_even(self):
        self.assertEqual(to_cents("0.015"), 2)
        self.assertEqual(to_cents("0.025"), 3)
        self.assertEqual(to_cents("0.035"), 4)
        self.assertEqual(to_cents("0.045"), 5)
        self.assertEqual(to_cents("0.055"), 6)

    def test_binary_float_error_does_not_change_a_tie(self):
        self.assertEqual(to_cents("0.285"), 29)
        self.assertEqual(to_cents("1.15"), 115)
        self.assertEqual(to_cents("1.005"), 101)
        self.assertEqual(to_cents("2.675"), 268)

    def test_zero_and_tiny_amounts(self):
        self.assertEqual(to_cents("0"), 0)
        self.assertEqual(to_cents("0.00"), 0)
        self.assertEqual(to_cents("0.004"), 0)
        self.assertEqual(to_cents("-0.004"), 0)

    def test_whole_and_one_decimal_amounts(self):
        self.assertEqual(to_cents("5"), 500)
        self.assertEqual(to_cents("12"), 1200)
        self.assertEqual(to_cents("7.5"), 750)
        self.assertEqual(to_cents("0.1"), 10)
        self.assertEqual(to_cents("-3"), -300)

    def test_huge_amount_at_the_half(self):
        self.assertEqual(to_cents("999999999999.995"), 100000000000000)
        self.assertEqual(to_cents("-999999999999.995"), -100000000000000)

    def test_result_is_an_integer(self):
        self.assertIsInstance(to_cents("0.125"), int)
        self.assertIsInstance(to_cents("-0.125"), int)

    def test_text_that_is_not_a_number_raises(self):
        for bad in ("abc", "", "δώδεκα"):
            with self.subTest(bad=bad):
                with self.assertRaises((ArithmeticError, ValueError)):
                    to_cents(bad)

    def test_repeated_calls_keep_no_state(self):
        for _ in range(3):
            self.assertEqual(to_cents("0.125"), 13)
            self.assertEqual(to_cents("-0.125"), -13)
            self.assertEqual(to_cents("0.124"), 12)

    def test_every_amount_from_minus_1_500_to_plus_1_500_thousandths(self):
        wrong = []
        for mills in range(-1500, 1501):
            text = _mills_text(mills)
            if to_cents(text) != _expected_cents(mills):
                wrong.append((text, to_cents(text), _expected_cents(mills)))
        self.assertEqual(wrong, [])

    def test_line_totals_round_each_unit_price(self):
        lines = [Line("x", "2.345", 1), Line("y", "0.005", 3)]
        self.assertEqual(invoice_total_cents(lines), 238)

    def test_empty_invoice_is_zero(self):
        self.assertEqual(invoice_total_cents([]), 0)
