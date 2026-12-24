from importlib import import_module

from case_report import report


def title(name):
    return import_module(f"σελίδες.{name}").ΤΙΤΛΟΣ


for name in ("αρχική", "καλάθι", "πληρωμή", "βοήθεια"):
    report(name, title, name)
