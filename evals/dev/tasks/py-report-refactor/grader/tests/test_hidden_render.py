import unittest
from decimal import Decimal

from reports.render import monthly_report


class HiddenRenderTest(unittest.TestCase):
    def test_thousands_separator(self):
        text = monthly_report("Q1", [("Salary", Decimal("1234.5"))])
        self.assertEqual(text, "Q1\n==\nSalary: 1,234.50\nTotal: 1,234.50\n")

    def test_negative_and_several_rows(self):
        rows = [("Sales", Decimal("1000.1")), ("Refund", Decimal("-250"))]
        text = monthly_report("Apr", rows)
        self.assertEqual(text, "Apr\n===\nSales: 1,000.10\nRefund: -250.00\nTotal: 750.10\n")

    def test_no_rows_still_has_a_total(self):
        self.assertEqual(monthly_report("Empty", []), "Empty\n=====\nTotal: 0.00\n")
