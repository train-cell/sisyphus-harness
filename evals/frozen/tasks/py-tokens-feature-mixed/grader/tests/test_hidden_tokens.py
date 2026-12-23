import unittest

from textkit.tokens import count_tokens, normalise


class HiddenTokensTest(unittest.TestCase):
    def test_count_ignores_extra_spaces(self):
        self.assertEqual(count_tokens("  a b  c "), 3)
        self.assertEqual(count_tokens(""), 0)

    def test_greek_words_count(self):
        self.assertEqual(count_tokens("λέξη δύο"), 2)

    def test_newlines_split(self):
        self.assertEqual(count_tokens("one\ntwo"), 2)

    def test_normalise_unchanged(self):
        self.assertEqual(normalise("  a  b "), "a b")
