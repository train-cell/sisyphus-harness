from case_report import report

import textkit
from textkit.initials import initials


def through_the_package(name):
    return textkit.initials(name)


def unchanged():
    return [textkit.count_words("one two"), sorted(textkit.__all__)]


report("two words", initials, "ada lovelace")
report("Greek with accents", initials, "ελένη άννα παππά")
report("both languages", initials, "Νίκος smith")
report("spaces of any kind", initials, "  ada \t king\nlovelace ")
report("one word", initials, "plato")
report("no word", initials, "")
report("only spaces", initials, "   ")
report("already large", initials, "ALAN MATHISON TURING")
report("a word with a hyphen is one word", initials, "jean-luc picard")
report("through the package", through_the_package, "ada lovelace")
report("what was there stays", unchanged)
