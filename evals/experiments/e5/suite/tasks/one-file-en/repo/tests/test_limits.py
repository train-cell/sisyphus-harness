import unittest

from shop import limits


class Limits(unittest.TestCase):
    def test_all_are_above_zero(self):
        for name in ("MOST_ITEMS", "MOST_WEIGHT_KG", "MOST_DAYS", "MOST_FILES"):
            self.assertGreater(getattr(limits, name), 0)


if __name__ == "__main__":
    unittest.main()
