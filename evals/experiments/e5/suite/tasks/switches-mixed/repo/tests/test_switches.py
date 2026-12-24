import unittest

from switches import cache, log, mail, search


class Switches(unittest.TestCase):
    def test_all_are_set(self):
        self.assertTrue(all((mail.RETRIES, cache.SECONDS, search.LIMIT, log.LEVEL)))


if __name__ == "__main__":
    unittest.main()
