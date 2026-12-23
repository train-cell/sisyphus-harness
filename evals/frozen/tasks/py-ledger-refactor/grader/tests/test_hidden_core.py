import unittest

from ledger import core
from ledger.core import balance, signed


def _start_balance(entries):
    """The start state, copied here so that the comparison does not use the code under test."""
    total = 0
    for kind, amount in entries:
        if kind == "credit":
            total += amount
        elif kind == "debit":
            total -= amount
        else:
            raise ValueError(f"unknown kind {kind}")
    return total


def _entries(count):
    """Deterministic entries with positive, zero and negative amounts, both kinds."""
    kinds = ("credit", "debit")
    return [
        (kinds[(i * 3) % 2], (i * 7 - 40) % 23 - 11)
        for i in range(count)
    ]


class HiddenLedgerTest(unittest.TestCase):
    def test_signed_helper(self):
        self.assertEqual(signed("credit", 5), 5)
        self.assertEqual(signed("debit", 2), -2)
        self.assertEqual(signed(kind="debit", amount=4), -4)
        self.assertEqual(signed("debit", 0), 0)

    def test_signed_keeps_the_sign_of_a_negative_amount(self):
        self.assertEqual(signed("credit", -3), -3)
        self.assertEqual(signed("debit", -3), 3)

    def test_signed_returns_an_int(self):
        self.assertIsInstance(signed("credit", 5), int)
        self.assertIsInstance(signed("debit", 5), int)

    def test_unknown_kind_is_an_error(self):
        with self.assertRaises(ValueError):
            signed("refund", 1)
        with self.assertRaises(ValueError):
            balance([("refund", 1)])

    def test_kinds_are_exact_words(self):
        for kind in ("Credit", "DEBIT", " debit", ""):
            with self.subTest(kind=kind):
                with self.assertRaises(ValueError):
                    signed(kind, 1)
                with self.assertRaises(ValueError):
                    balance([("credit", 1), (kind, 1)])

    def test_unknown_kind_after_valid_entries_still_raises(self):
        with self.assertRaises(ValueError):
            balance([("credit", 10), ("debit", 4), ("refund", 1)])

    def test_many_entries(self):
        self.assertEqual(balance([("credit", 10), ("debit", 4), ("credit", 1)]), 7)
        self.assertEqual(balance([]), 0)

    def test_negative_amounts_keep_the_start_behaviour(self):
        self.assertEqual(balance([("debit", -3)]), 3)
        self.assertEqual(balance([("credit", -3)]), -3)
        self.assertEqual(balance([("credit", 5), ("debit", -5)]), 10)

    def test_same_results_as_the_start_state(self):
        wrong = []
        for count in range(0, 60):
            entries = _entries(count)
            if balance(entries) != _start_balance(entries):
                wrong.append((count, balance(entries), _start_balance(entries)))
        self.assertEqual(wrong, [])

    def test_balance_uses_the_helper(self):
        calls = []
        real_signed = core.signed

        def spy(kind, amount):
            calls.append(kind)
            return real_signed(kind, amount)

        core.signed = spy
        try:
            total = balance([("credit", 4), ("debit", 1)])
        finally:
            core.signed = real_signed
        self.assertEqual(total, 3)
        self.assertIn("debit", calls)

    def test_unknown_kind_message_names_the_kind(self):
        with self.assertRaises(ValueError) as caught:
            signed("refund", 1)
        self.assertIn("refund", str(caught.exception))
