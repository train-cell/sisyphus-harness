"""Text reports for the monthly ledger."""

from decimal import Decimal


def money(value: Decimal) -> str:
    return f"{value.quantize(Decimal('0.01')):,.2f}"


def summary_line(label: str, value: Decimal) -> str:
    return f"{label}: {money(value)}"


def header(title: str) -> str:
    return title + "\n" + "=" * len(title)


def monthly_report(title: str, rows: list[tuple[str, Decimal]]) -> str:
    lines = [header(title)]
    for label, value in rows:
        lines.append(summary_line(label, value))
    total = sum((value for _, value in rows), Decimal("0"))
    lines.append(summary_line("Total", total))
    return "\n".join(lines) + "\n"
