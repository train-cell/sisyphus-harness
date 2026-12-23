import unittest

from billing.invoice import Line, invoice_total_cents
from billing.money import to_cents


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
