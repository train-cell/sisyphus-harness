from decimal import Decimal as D

from case_report import report
from reports import render
from reports.render import header, money, monthly_report, row_lines, summary_line, total_line


def rows(pairs):
    return [(label, D(value)) for label, value in pairs]


def twenty_five_rows():
    return [(f"Row {i}", D(i) / D(7)) for i in range(25)]


def forty_reports():
    return [
        monthly_report(f"T{n}", [(f"L{k}", D(k * 37 - n * 11) / D(8)) for k in range(n % 7)])
        for n in range(40)
    ]


def two_row_sets_same_title():
    return [monthly_report("Q", rows([("A", "1")])), monthly_report("Q", rows([("B", "2")]))]


def rows_after_report():
    before = rows([("A", "1"), ("B", "2")])
    monthly_report("T", before)
    return [[label, str(value)] for label, value in before]


report("title Q1, one salary row", monthly_report, "Q1", rows([("Salary", "1234.5")]))
report("two rows with a refund", monthly_report, "Apr", rows([("Sales", "1000.1"), ("Refund", "-250")]))
report("no rows, title Empty", monthly_report, "Empty", [])
report("empty title, no rows", monthly_report, "", [])
report("half-cent amounts 0.125 and 0.135", monthly_report, "Half", rows([("Tie", "0.125"), ("Tie2", "0.135")]))
report("tiny negative and positive amounts", monthly_report, "Neg zero", rows([("Adj", "-0.004"), ("Adj2", "0.004")]))
report("huge and tiny amounts", monthly_report, "Big", rows([("Huge", "9999999999999.995"), ("Tiny", "0.001")]))
report("Greek labels and title", monthly_report, "Greek", rows([("Ενοίκιο", "650"), ("Μισθός", "1234.56")]))
report("title with the VAT rate", monthly_report, "ΦΠΑ 24%", rows([("VAT", "24.00")]))
report("twenty-five rows", monthly_report, "Long", twenty_five_rows())
report("one row of zero", monthly_report, "Zero", rows([("Z", "0")]))
report("two negative rows", monthly_report, "Negative total", rows([("A", "-5"), ("B", "-7.5")]))
report("twenty digits and five decimals", monthly_report, "Many digits", rows([("P", "12345678901234567890.12345")]))
report("labels with spaces", monthly_report, "Spaces", rows([("  padded  ", "1")]))
report("label with a colon", monthly_report, "Colon: here", rows([("Total-like", "1")]))
report("row labelled Total", monthly_report, "Label Total", rows([("Total", "2")]))
report("accented letters", monthly_report, "ünïcödé", rows([("ü", "3.333")]))
report("forty generated reports", forty_reports)
report("row_lines of two rows", row_lines, rows([("A", "1"), ("B", "2.5")]))
report("row_lines of no rows", row_lines, [])
report("total_line of two rows", total_line, rows([("A", "1"), ("B", "2")]))
report("total_line of no rows", total_line, [])
report("money of 0.125", money, D("0.125"))
report("money of 0.135", money, D("0.135"))
report("money of -0.001", money, D("-0.001"))
report("money of 1234567.891", money, D("1234567.891"))
report("summary of 900", summary_line, "Rent", D("900"))
report("summary of -0.004", summary_line, "Adj", D("-0.004"))
report("header of ab", header, "ab")
report("header of an empty title", header, "")
report("a row whose value is text", monthly_report, "X", [("a", "1")])
report("a row with one item", monthly_report, "X", [("a",)])
report("the rows after the report", rows_after_report)
report("same title, two row sets", two_row_sets_same_title)


def report_with_other_helpers():
    kept = render.row_lines, render.total_line
    render.row_lines = lambda rows: ["text of the first helper"]
    render.total_line = lambda rows: "text of the second helper"
    try:
        return monthly_report("T", rows([("A", "1"), ("B", "2")]))
    finally:
        render.row_lines, render.total_line = kept


report("the report with other helpers in the module", report_with_other_helpers)
