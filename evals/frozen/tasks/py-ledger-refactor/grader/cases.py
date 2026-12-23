from case_report import report
from ledger.core import balance, signed


def entries(count):
    kinds = ("credit", "debit")
    return [(kinds[(i * 3) % 2], (i * 7 - 40) % 23 - 11) for i in range(count)]


def balances_for_counts():
    return [balance(entries(count)) for count in range(0, 60)]


def error_names(calls):
    names = []
    for call in calls:
        try:
            call()
            names.append("none")
        except Exception as error:
            names.append(type(error).__name__)
    return names


def message_of(call):
    try:
        call()
    except ValueError as error:
        return str(error)
    return "no error"


def result_types():
    return [type(signed("credit", 5)).__name__, type(signed("debit", 5)).__name__]


report("credit of 5", signed, "credit", 5)
report("debit of 2", signed, "debit", 2)
report("debit of 4, keyword arguments", lambda: signed(kind="debit", amount=4))
report("debit of 0", signed, "debit", 0)
report("credit of negative 3", signed, "credit", -3)
report("debit of negative 3", signed, "debit", -3)
report("types of signed results", result_types)
report("unknown kind refund in signed", error_names, [lambda: signed("refund", 1)])
report("unknown kind refund in balance", error_names, [lambda: balance([("refund", 1)])])
report("kinds that are not exact words", error_names, [
    lambda: signed("Credit", 1),
    lambda: signed("DEBIT", 1),
    lambda: signed(" debit", 1),
    lambda: signed("", 1),
])
report("unknown kind with a zero amount", error_names, [lambda: balance([("refund", 0)])])
report("unknown kind after valid entries", error_names, [
    lambda: balance([("credit", 10), ("debit", 4), ("refund", 1)]),
])
report("message for the unknown kind refund", message_of, lambda: signed("refund", 1))
report("two entries", balance, [("credit", 5), ("debit", 2)])
report("three entries", balance, [("credit", 10), ("debit", 4), ("credit", 1)])
report("no entries", balance, [])
report("balance of one negative debit", balance, [("debit", -3)])
report("balance of one negative credit", balance, [("credit", -3)])
report("credit of 5 and debit of negative 5", balance, [("credit", 5), ("debit", -5)])
report("sixty counts of generated entries", balances_for_counts)


def entries_after_balance():
    entries = [("credit", 5), ("debit", 2)]
    balance(entries)
    return [list(entry) for entry in entries]


report("the entries list after balance", entries_after_balance)
