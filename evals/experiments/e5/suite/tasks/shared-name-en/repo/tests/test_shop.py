import unittest

from shop.invoice import total
from shop.offer import reduced
from shop.receipt import line


class Shop(unittest.TestCase):
    def test_the_shop_can_sell(self):
        self.assertEqual(total(1000), 1240)
        self.assertLess(reduced(1000), 1000)
        self.assertIn("Eleni", line("Eleni"))


if __name__ == "__main__":
    unittest.main()
