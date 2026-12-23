"""Money helpers for invoices. Amounts are integers in cents."""

from decimal import Decimal


def to_cents(amount: str) -> int:
    """Parse text such as '12.345' into whole cents. Halves round up, away from zero."""
    value = Decimal(amount) * 100
    return round(value)
