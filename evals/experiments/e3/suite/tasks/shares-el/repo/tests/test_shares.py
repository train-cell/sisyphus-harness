import unittest

from money.shares import shares


class Shares(unittest.TestCase):
    def test_equal(self):
        self.assertEqual(shares(300, 3), [100, 100, 100])


if __name__ == "__main__":
    unittest.main()
