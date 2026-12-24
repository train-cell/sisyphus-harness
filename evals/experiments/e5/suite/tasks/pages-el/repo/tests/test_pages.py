import unittest
from importlib import import_module


class Pages(unittest.TestCase):
    def test_every_page_has_a_title(self):
        for name in ("αρχική", "καλάθι", "πληρωμή", "βοήθεια"):
            self.assertTrue(import_module(f"σελίδες.{name}").ΤΙΤΛΟΣ)


if __name__ == "__main__":
    unittest.main()
