import unittest
from decimal import Decimal

from reports import render
from reports.render import header, money, monthly_report, row_lines, summary_line, total_line


def _start_money(value):
    return f"{value.quantize(Decimal('0.01')):,.2f}"


def _start_summary_line(label, value):
    return f"{label}: {_start_money(value)}"


def _start_header(title):
    return title + "\n" + "=" * len(title)


def _start_monthly_report(title, rows):
    """The start state, copied here so that the comparison does not use the code under test."""
    lines = [_start_header(title)]
    for label, value in rows:
        lines.append(_start_summary_line(label, value))
    total = sum((value for _, value in rows), Decimal("0"))
    lines.append(_start_summary_line("Total", total))
    return "\n".join(lines) + "\n"


SAME_OUTPUT_CASES = [
    ("Q1", [("Salary", Decimal("1234.5"))]),
    ("Apr", [("Sales", Decimal("1000.1")), ("Refund", Decimal("-250"))]),
    ("Empty", []),
    ("", []),
    ("Half", [("Tie", Decimal("0.125")), ("Tie2", Decimal("0.135"))]),
    ("Neg zero", [("Adj", Decimal("-0.004")), ("Adj2", Decimal("0.004"))]),
    ("Big", [("Huge", Decimal("9999999999999.995")), ("Tiny", Decimal("0.001"))]),
    ("Greek", [("Ενοίκιο", Decimal("650")), ("Μισθός", Decimal("1234.56"))]),
    ("ΦΠΑ 24%", [("VAT", Decimal("24.00"))]),
    ("Long", [(f"Row {i}", Decimal(i) / Decimal(7)) for i in range(25)]),
    ("Zero", [("Z", Decimal("0"))]),
    ("Negative total", [("A", Decimal("-5")), ("B", Decimal("-7.5"))]),
    ("Many digits", [("P", Decimal("12345678901234567890.12345"))]),
    ("Spaces", [("  padded  ", Decimal("1"))]),
    ("Colon: here", [("Total-like", Decimal("1"))]),
    ("Label Total", [("Total", Decimal("2"))]),
    ("ünïcödé", [("ü", Decimal("3.333"))]),
] + [
    (f"T{n}", [(f"L{k}", Decimal(k * 37 - n * 11) / Decimal(8)) for k in range(n % 7)])
    for n in range(40)
]


class HiddenRenderTest(unittest.TestCase):
    def test_thousands_separator(self):
        text = monthly_report("Q1", [("Salary", Decimal("1234.5"))])
        self.assertEqual(text, "Q1\n==\nSalary: 1,234.50\nTotal: 1,234.50\n")

    def test_negative_and_several_rows(self):
        rows = [("Sales", Decimal("1000.1")), ("Refund", Decimal("-250"))]
        text = monthly_report("Apr", rows)
        self.assertEqual(text, "Apr\n===\nSales: 1,000.10\nRefund: -250.00\nTotal: 750.10\n")

    def test_no_rows_still_has_a_total(self):
        self.assertEqual(monthly_report("Empty", []), "Empty\n=====\nTotal: 0.00\n")

    def test_money_keeps_the_start_rounding(self):
        self.assertEqual(money(Decimal("0.125")), "0.12")
        self.assertEqual(money(Decimal("0.135")), "0.14")
        self.assertEqual(money(Decimal("-0.001")), "-0.00")
        self.assertEqual(money(Decimal("1234567.891")), "1,234,567.89")

    def test_summary_and_header_keep_their_text(self):
        self.assertEqual(summary_line("Rent", Decimal("900")), "Rent: 900.00")
        self.assertEqual(summary_line("Adj", Decimal("-0.004")), "Adj: -0.00")
        self.assertEqual(header("ab"), "ab\n==")
        self.assertEqual(header(""), "\n")

    def test_helpers_return_their_lines(self):
        self.assertEqual(row_lines([("A", Decimal("1")), ("B", Decimal("2.5"))]), ["A: 1.00", "B: 2.50"])
        self.assertEqual(row_lines([]), [])
        self.assertEqual(total_line([("A", Decimal("1")), ("B", Decimal("2"))]), "Total: 3.00")
        self.assertEqual(total_line([]), "Total: 0.00")

    def test_monthly_report_calls_both_helpers(self):
        calls = []
        real_row_lines, real_total_line = render.row_lines, render.total_line

        def row_spy(*args, **kwargs):
            calls.append("row_lines")
            return real_row_lines(*args, **kwargs)

        def total_spy(*args, **kwargs):
            calls.append("total_line")
            return real_total_line(*args, **kwargs)

        render.row_lines, render.total_line = row_spy, total_spy
        try:
            text = monthly_report("Q", [("A", Decimal("1"))])
        finally:
            render.row_lines, render.total_line = real_row_lines, real_total_line
        self.assertIn("row_lines", calls)
        self.assertIn("total_line", calls)
        self.assertEqual(text, "Q\n=\nA: 1.00\nTotal: 1.00\n")

    def test_same_bytes_as_the_start_state(self):
        wrong = []
        for title, rows in SAME_OUTPUT_CASES:
            got = monthly_report(title, rows)
            want = _start_monthly_report(title, rows)
            if got != want:
                wrong.append((title, got, want))
        self.assertEqual(wrong, [])

    def test_same_errors_as_the_start_state(self):
        with self.assertRaises((AttributeError, TypeError)):
            monthly_report("X", [("a", "1")])
        with self.assertRaises((ValueError, TypeError)):
            monthly_report("X", [("a",)])

    def test_input_rows_are_not_changed(self):
        rows = [("A", Decimal("1")), ("B", Decimal("2"))]
        monthly_report("T", rows)
        self.assertEqual(rows, [("A", Decimal("1")), ("B", Decimal("2"))])

    def test_same_title_with_other_rows_gives_its_own_report(self):
        first = monthly_report("Q", [("A", Decimal("1"))])
        second = monthly_report("Q", [("B", Decimal("2"))])
        self.assertEqual(second, "Q\n=\nB: 2.00\nTotal: 2.00\n")
        self.assertNotEqual(first, second)
