import unittest

from units.heat import fahrenheit
from units.length import inches
from units.volume import gallons
from units.weight import pounds


class Whole(unittest.TestCase):
    def test_whole_numbers(self):
        self.assertEqual((inches(254), fahrenheit(100)), (100, 212))
        self.assertEqual((pounds(0), gallons(0)), (0, 0))


if __name__ == "__main__":
    unittest.main()
