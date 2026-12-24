from case_report import report

from shop import limits

for name in ("MOST_ITEMS", "MOST_WEIGHT_KG", "MOST_DAYS", "MOST_FILES"):
    report(name, getattr, limits, name)
