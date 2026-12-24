"""Amounts in cents."""


def round_half_up(value: float) -> int:
    """The nearest whole cent. A half goes up."""
    return int(value + 0.5)


def show_cents(cents: int) -> str:
    return f"{cents // 100}.{cents % 100:02d}"
