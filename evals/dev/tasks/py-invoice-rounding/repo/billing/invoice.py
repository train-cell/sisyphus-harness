"""Invoice totals built from line items."""

from dataclasses import dataclass

from billing.money import to_cents


@dataclass(frozen=True)
class Line:
    sku: str
    unit_price: str
    quantity: int


def line_total_cents(line: Line) -> int:
    if line.quantity < 0:
        raise ValueError("quantity must not be negative")
    return to_cents(line.unit_price) * line.quantity


def invoice_total_cents(lines: list[Line]) -> int:
    return sum(line_total_cents(line) for line in lines)
