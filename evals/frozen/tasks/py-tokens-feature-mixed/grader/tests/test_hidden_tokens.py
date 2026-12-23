import unittest

from textkit.tokens import count_tokens, normalise


class HiddenTokensTest(unittest.TestCase):
    def test_count_ignores_extra_spaces(self):
        self.assertEqual(count_tokens("  a b  c "), 3)
        self.assertEqual(count_tokens(""), 0)

    def test_greek_words_count(self):
        self.assertEqual(count_tokens("λέξη δύο"), 2)

    def test_newlines_split(self):
        self.assertEqual(count_tokens("one\ntwo"), 2)

    def test_normalise_unchanged(self):
        self.assertEqual(normalise("  a  b "), "a b")

    def test_tabs_and_line_breaks_split(self):
        self.assertEqual(count_tokens("a\tb\n\nc  d\r\ne"), 5)
        self.assertEqual(count_tokens("\ta\t"), 1)

    def test_punctuation_and_apostrophes_stay_with_their_word(self):
        self.assertEqual(count_tokens("λέξη, δύο."), 2)
        self.assertEqual(count_tokens("don't stop"), 2)
        self.assertEqual(count_tokens("e-mail x"), 2)

    def test_a_dash_between_spaces_is_a_group_too(self):
        self.assertEqual(count_tokens("a — b"), 3)

    def test_numbers_and_symbols_are_groups(self):
        self.assertEqual(count_tokens("12 3,5 %"), 3)
        self.assertEqual(count_tokens("abc 123 αβγ"), 3)

    def test_decomposed_greek_accents_are_one_word(self):
        self.assertEqual(count_tokens("ε\u0301 ο\u0301"), 2)
        self.assertEqual(count_tokens("ε\u0301\u0301 ό"), 2)

    def test_characters_outside_the_basic_plane(self):
        self.assertEqual(count_tokens("😀 hi 𝔸"), 3)

    def test_only_spaces_and_line_breaks_give_zero(self):
        self.assertEqual(count_tokens("   \n\t "), 0)
        self.assertEqual(count_tokens(""), 0)

    def test_one_word_without_separators(self):
        self.assertEqual(count_tokens("λέξη"), 1)
        self.assertEqual(count_tokens("x"), 1)
        self.assertEqual(count_tokens("   x   "), 1)

    def test_long_text(self):
        self.assertEqual(count_tokens(" ".join(["λ"] * 10000)), 10000)
        self.assertEqual(count_tokens("\n".join(["word"] * 5000)), 5000)

    def test_many_separator_mixes(self):
        words = ["λέξη", "a", "don't", "x-y", "😀", "ό", "ΑΒΓ", "1,5", "é"]
        separators = [" ", "\n", "  ", "\n\n", "\t", " \t "]
        wrong = []
        for count in range(0, 40):
            picked = [words[(i * 5) % len(words)] for i in range(count)]
            text = "".join(
                separators[(i * 7) % len(separators)] + word for i, word in enumerate(picked)
            )
            text = separators[count % len(separators)] + text + "\n"
            if count_tokens(text) != count:
                wrong.append((count, count_tokens(text)))
        self.assertEqual(wrong, [])

    def test_matches_the_normalised_text(self):
        for sample in ["  α  β\n γ ", "", "   ", "one two\tthree", "ό ά"]:
            normal = normalise(sample)
            expected = 0 if not normal else normal.count(" ") + 1
            self.assertEqual(count_tokens(sample), expected, sample)

    def test_normalise_keeps_its_spacing_rules(self):
        self.assertEqual(normalise("  α  β\n γ "), "α β γ")
        self.assertEqual(normalise(""), "")
        self.assertEqual(normalise("   "), "")

    def test_result_is_an_int(self):
        self.assertIsInstance(count_tokens("a b"), int)

    def test_repeated_calls_give_the_same_answer(self):
        for _ in range(3):
            self.assertEqual(count_tokens("λέξη δύο"), 2)
            self.assertEqual(count_tokens("  "), 0)
