from case_report import report

from net import retry


def tries():
    return retry.MOST_TRIES


def first_wait():
    return retry.FIRST_WAIT_S


def all_waits():
    return sum(retry.waits())


report("the waits", retry.waits)
report("the number of tries", tries)
report("the first wait", first_wait)
report("the sum of all waits", all_waits)
