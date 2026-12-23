import csv
import inspect
import unittest

import csvlite.parse
from csvlite.parse import parse_line


def _quote(field):
    """Quote a field the way CSV writers do: when it has a comma or a double quote."""
    if '"' in field or "," in field:
        return '"' + field.replace('"', '""') + '"'
    return field


class HiddenParseTest(unittest.TestCase):
    def test_quoted_comma_stays_in_one_field(self):
        self.assertEqual(parse_line('a,"b,c",d'), ["a", "b,c", "d"])

    def test_doubled_quotes(self):
        self.assertEqual(parse_line('"he said ""hi""",x'), ['he said "hi"', "x"])

    def test_numbers(self):
        self.assertEqual(parse_line("1,2,3"), ["1", "2", "3"])

    def test_doubled_quotes_inside_a_quoted_field_with_a_comma(self):
        self.assertEqual(parse_line('x,"say ""a, b"" now",y'), ["x", 'say "a, b" now', "y"])

    def test_quote_in_the_middle_of_a_plain_field_is_a_plain_character(self):
        self.assertEqual(parse_line('ab"c,d'), ['ab"c', "d"])

    def test_whole_line_quoted(self):
        self.assertEqual(parse_line('"a,b"'), ["a,b"])

    def test_empty_fields_are_kept(self):
        self.assertEqual(parse_line("a,,c"), ["a", "", "c"])
        self.assertEqual(parse_line("a,b,"), ["a", "b", ""])
        self.assertEqual(parse_line('a,"",c'), ["a", "", "c"])

    def test_spaces_around_fields_are_removed(self):
        self.assertEqual(parse_line("a, b ,c  "), ["a", "b", "c"])
        self.assertEqual(parse_line("  a  ,b"), ["a", "b"])

    def test_greek_text_with_quoted_commas(self):
        self.assertEqual(parse_line('"Αθήνα, Ελλάδα",2026'), ["Αθήνα, Ελλάδα", "2026"])
        self.assertEqual(parse_line('Ψωμί,"Γάλα, 1 λτ",3'), ["Ψωμί", "Γάλα, 1 λτ", "3"])

    def test_signature_is_unchanged(self):
        self.assertEqual(list(inspect.signature(parse_line).parameters), ["line"])

    def test_returns_a_list_of_strings(self):
        result = parse_line('a,"b"')
        self.assertIsInstance(result, list)
        self.assertTrue(all(isinstance(field, str) for field in result))

    def test_uses_the_standard_csv_module(self):
        real_reader = csv.reader
        calls = []

        def spy(*args, **kwargs):
            calls.append(args)
            return real_reader(*args, **kwargs)

        csv.reader = spy
        try:
            result = parse_line('a,"b,c",d')
        finally:
            csv.reader = real_reader
        self.assertEqual(result, ["a", "b,c", "d"])
        bound = any(value is csv or value is real_reader for value in vars(csvlite.parse).values())
        self.assertTrue(bool(calls) or bound, "parse_line does not use the csv module")

    def test_many_lines_built_from_known_fields(self):
        wrong = []
        for i in range(200):
            fields = [f"v{i}", f'q,"{i}"', f"Ελλάδα {i % 5}", "", f"x{i % 7} y", f"a,b{i}"]
            line = ",".join(_quote(field) for field in fields)
            if parse_line(line) != fields:
                wrong.append(line)
        self.assertEqual(wrong, [])

    def test_space_before_a_quoted_field_is_skipped(self):
        self.assertEqual(parse_line('a, "b,c", d'), ["a", "b,c", "d"])
        self.assertEqual(parse_line('x,  "y, z"'), ["x", "y, z"])

    def test_blank_line_gives_one_empty_field_as_before(self):
        self.assertEqual(parse_line(""), [""])

    def test_one_call_does_not_change_the_next(self):
        parse_line("p,q")
        self.assertEqual(parse_line("1,2"), ["1", "2"])
        self.assertEqual(parse_line(""), [""])
