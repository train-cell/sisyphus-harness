from case_report import report
from billing.invoice import Line, invoice_total_cents
from billing.money import to_cents


def amounts(texts):
    return [to_cents(text) for text in texts]


def mills_text(mills):
    sign = "-" if mills < 0 else ""
    size = abs(mills)
    return f"{sign}{size // 1000}.{size % 1000:03d}"


def every_thousandth():
    return [to_cents(mills_text(mills)) for mills in range(-1500, 1501)]


def same_call_again():
    return (
        [to_cents("0.125") for _ in range(3)]
        + [to_cents("-0.125") for _ in range(3)]
        + [to_cents("0.124")]
    )


def not_a_number(text):
    try:
        to_cents(text)
    except (ArithmeticError, ValueError):
        return True
    return False


def line_totals(lines):
    return invoice_total_cents(lines)


report("half cent, positive and negative", amounts, ["0.125", "-0.125"])
report("just under and just over a half cent", amounts, ["0.124", "0.1249", "0.126", "0.1251", "-0.124", "-0.126"])
report("half a cent at the smallest amounts", amounts, ["0.005", "-0.005", "0.004", "-0.004", "0.01"])
report("a half at each decimal place", amounts, ["0.015", "0.025", "0.035", "0.045", "0.055"])
report("0.285, 1.15, 1.005 and 2.675", amounts, ["0.285", "1.15", "1.005", "2.675"])
report("halves of two thousandths", amounts, ["2.345", "2.344", "-2.345", "-2.344"])
report("large amounts at the half", amounts, ["12345.675", "-12345.675"])
report("huge amounts at the half", amounts, ["999999999999.995", "-999999999999.995"])
report("zero and tiny amounts", amounts, ["0", "0.00", "0.004", "-0.004"])
report("whole and one-decimal amounts", amounts, ["5", "12", "7.5", "0.1", "-3"])
report("every amount from -1.500 to 1.500 in steps of 0.001", every_thousandth)
report("the same amount again and again", same_call_again)
report("text abc", not_a_number, "abc")
report("empty text", not_a_number, "")
report("text with Greek letters", not_a_number, "δώδεκα")
report("two lines, one with a half cent", line_totals, [Line("a", "0.125", 2), Line("b", "1.005", 1)])
report("two lines with half-cent unit prices", line_totals, [Line("x", "2.345", 1), Line("y", "0.005", 3)])
report("empty invoice", line_totals, [])
report("type of a result", lambda: [type(to_cents("-0.125")).__name__])
