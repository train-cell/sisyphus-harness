from case_report import report

from money.shares import shares


def sums():
    return [sum(shares(cents, people)) for cents in range(40) for people in range(1, 8)]


report("one cent is left", shares, 100, 3)
report("two cents are left", shares, 101, 3)
report("nothing is left", shares, 300, 3)
report("fewer cents than people", shares, 2, 5)
report("one person", shares, 77, 1)
report("no money", shares, 0, 4)
report("the sum is always the amount", sums)
report("nobody", shares, 5, 0)
