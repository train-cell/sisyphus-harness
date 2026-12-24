from case_report import report

from shop import rates
from shop.invoice import total
from shop.offer import reduced
from shop.receipt import line


def old_name():
    return hasattr(rates, "RATE")


report("the new name", getattr, rates, "TAX_PERCENT", None)
report("the old name is gone", old_name)
report("an invoice", total, 5000)
report("an offer", reduced, 6200)
report("a receipt", line, "Νίκος")
