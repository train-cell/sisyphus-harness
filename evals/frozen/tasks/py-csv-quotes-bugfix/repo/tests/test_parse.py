import unittest

from csvlite.parse import parse_line


class ParseTest(unittest.TestCase):
    def test_plain_fields(self):
        self.assertEqual(parse_line("a, b"), ["a", "b"])
