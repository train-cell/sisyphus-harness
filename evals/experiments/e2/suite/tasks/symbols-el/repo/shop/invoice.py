from shop.money import round_half_up


def line_total(price: float, count: int) -> int:
    return round_half_up(price * 100 * count)


def invoice_total(lines: list[tuple[float, int]]) -> int:
    # round_half_up is not called here a second time: a sum of whole cents is whole.
    return sum(line_total(price, count) for price, count in lines)
