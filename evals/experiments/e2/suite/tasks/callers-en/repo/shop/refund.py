from shop.money import round_half_up, show_cents


def refund_amount(paid: int, share: float) -> int:
    return round_half_up(paid * share)


def refund_text(paid: int, share: float) -> str:
    return show_cents(refund_amount(paid, share))
