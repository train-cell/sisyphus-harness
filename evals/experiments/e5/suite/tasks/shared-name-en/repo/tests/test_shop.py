import unittest

from shop.invoice import total
from shop.offer import without_tax
from shop.receipt import line


class Shop(unittest.TestCase):
    def test_all_use_the_same_rate(self):
        self.assertEqual((total(1000), without_tax(1240), line()), (1240, 1000, "tax 24 %"))


if __name__ == "__main__":
    unittest.main()
