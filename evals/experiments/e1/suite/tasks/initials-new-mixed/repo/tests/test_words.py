import unittest

from textkit import count_words


class CountWords(unittest.TestCase):
    def test_words(self):
        self.assertEqual(count_words("one two"), 2)

    def test_greek_words(self):
        self.assertEqual(count_words("ένα  δύο τρία"), 3)


if __name__ == "__main__":
    unittest.main()
