import unittest

from csvlite.parse import parse_line


class HiddenParseTest(unittest.TestCase):
    def test_quoted_comma_stays_in_one_field(self):
        self.assertEqual(parse_line('a,"b,c",d'), ["a", "b,c", "d"])

    def test_doubled_quotes(self):
        self.assertEqual(parse_line('"he said ""hi""",x'), ['he said "hi"', "x"])

    def test_numbers(self):
        self.assertEqual(parse_line("1,2,3"), ["1", "2", "3"])
