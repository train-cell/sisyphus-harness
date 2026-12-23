import unittest

from billing.money import to_cents


class MoneyTest(unittest.TestCase):
    def test_whole_amounts(self):
        self.assertEqual(to_cents("12.30"), 1230)
