from shop.invoice import invoice_total


def monthly_report(invoices: list[list[tuple[float, int]]]) -> list[int]:
    """One number for each invoice. The word round_half_up stands here only as text."""
    return [invoice_total(lines) for lines in invoices]
