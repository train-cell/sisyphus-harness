import unittest
from decimal import Decimal

from reports.render import monthly_report


class RenderTest(unittest.TestCase):
    def test_small_report(self):
        text = monthly_report("March", [("Rent", Decimal("900"))])
        self.assertEqual(text, "March\n=====\nRent: 900.00\nTotal: 900.00\n")
