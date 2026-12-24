import unittest

from shop.invoice import invoice_total


class Invoice(unittest.TestCase):
    def test_total(self):
        self.assertEqual(invoice_total([(1.25, 2)]), 250)
