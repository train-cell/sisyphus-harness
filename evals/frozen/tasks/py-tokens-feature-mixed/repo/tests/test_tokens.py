import unittest

from textkit.tokens import normalise


class TokensTest(unittest.TestCase):
    def test_spaces(self):
        self.assertEqual(normalise(" a   b "), "a b")
