from case_report import report
from textkit.tokens import count_tokens, normalise


def mixed_texts():
    words = ["λέξη", "a", "don't", "x-y", "😀", "ό", "ΑΒΓ", "1,5", "é"]
    separators = [" ", "\n", "  ", "\n\n", "\t", " \t "]
    texts = []
    for place in range(40):
        size = (place * 7 + 3) % 40
        picked = [words[(i * 5) % len(words)] for i in range(size)]
        text = "".join(separators[(i * 7) % len(separators)] + word for i, word in enumerate(picked))
        texts.append(separators[size % len(separators)] + text + "\n")
    return texts


# Only the finished texts, in a mixed order: no variable here holds a number that is right.
TEXTS = mixed_texts()


def separator_mixes():
    return [count_tokens(text) for text in TEXTS]


def matches_normalised():
    return [count_tokens(sample) for sample in ["  α  β\n γ ", "", "   ", "one two\tthree", "ό ά"]]


def repeated():
    return [count_tokens("λέξη δύο"), count_tokens("  "), count_tokens("λέξη δύο"), count_tokens("  "),
            count_tokens("λέξη δύο"), count_tokens("  ")]


report("two spaces around three words", count_tokens, "  a b  c ")
report("empty text", count_tokens, "")
report("two Greek words", count_tokens, "λέξη δύο")
report("line break between two words", count_tokens, "one\ntwo")
report("tabs, blank line and carriage return", count_tokens, "a\tb\n\nc  d\r\ne")
report("a tab, a word, a tab", count_tokens, "\ta\t")
report("Greek word with a comma and a full stop", count_tokens, "λέξη, δύο.")
report("apostrophe inside a word", count_tokens, "don't stop")
report("hyphenated word and a word", count_tokens, "e-mail x")
report("a dash between two words", count_tokens, "a — b")
report("numbers and symbols", count_tokens, "12 3,5 %")
report("Latin, digits and Greek", count_tokens, "abc 123 αβγ")
report("decomposed accents in two words", count_tokens, "ε\u0301 ο\u0301")
report("decomposed accent with a second mark", count_tokens, "ε\u0301\u0301 ό")
report("emoji and a letter outside the basic plane", count_tokens, "😀 hi 𝔸")
report("only spaces, tabs and line breaks", count_tokens, "   \n\t ")
report("one Greek word", count_tokens, "λέξη")
report("one letter", count_tokens, "x")
report("one letter with spaces around it", count_tokens, "   x   ")
report("ten thousand lambdas", count_tokens, " ".join(["λ"] * 10000))
report("five thousand lines", count_tokens, "\n".join(["word"] * 5000))
report("forty texts with mixed separators", separator_mixes)
report("counts match the normalised text", matches_normalised)
report("normalise of mixed spacing", normalise, "  α  β\n γ ")
report("normalise of empty text", normalise, "")
report("normalise of spaces only", normalise, "   ")
report("type of the result", lambda: type(count_tokens("a b")).__name__)
report("repeated calls", repeated)
