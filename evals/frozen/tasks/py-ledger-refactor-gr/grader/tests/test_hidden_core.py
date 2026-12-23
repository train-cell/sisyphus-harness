import unittest

from ledger.core import balance, signed


class HiddenLedgerTest(unittest.TestCase):
    def test_signed_helper(self):
        self.assertEqual(signed("credit", 5), 5)
        self.assertEqual(signed("debit", 2), -2)

    def test_unknown_kind_is_an_error(self):
        with self.assertRaises(ValueError):
            signed("refund", 1)
        with self.assertRaises(ValueError):
            balance([("refund", 1)])

    def test_many_entries(self):
        self.assertEqual(balance([("credit", 10), ("debit", 4), ("credit", 1)]), 7)
        self.assertEqual(balance([]), 0)
