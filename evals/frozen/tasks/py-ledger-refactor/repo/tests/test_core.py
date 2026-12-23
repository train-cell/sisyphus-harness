import unittest

from ledger.core import balance


class LedgerTest(unittest.TestCase):
    def test_credit_and_debit(self):
        self.assertEqual(balance([("credit", 5), ("debit", 2)]), 3)
