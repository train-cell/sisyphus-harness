import unittest

from net.retry import waits


class Waits(unittest.TestCase):
    def test_grows(self):
        found = waits()
        self.assertEqual(found, sorted(found))


if __name__ == "__main__":
    unittest.main()
