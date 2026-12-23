from case_report import report
from stats.core import mean, window_sums


def input_after_a_call():
    values = [1, 2, 3, 4]
    window_sums(values, 2)
    return values


def three_calls():
    return [window_sums([1, 2, 3, 4], 2) for _ in range(3)]


def one_size_two_lists():
    return [window_sums([1, 2, 3], 2), window_sums([10, 20, 30], 2)]


def changed_result():
    window_sums([1, 2, 3], 2).append(0)
    return window_sums([1, 2, 3], 2)


def long_list(size):
    sums = window_sums(list(range(10000)), size)
    return [type(sums).__name__, len(sums), sum(sums), sums[0], sums[4999], sums[-1]]


report("four values, size 2", window_sums, [1, 2, 3, 4], 2)
report("four values, size 3", window_sums, [1, 2, 3, 4], 3)
report("unsorted values, size 3", window_sums, [9, 1, 5, 2], 3)
report("size 1", window_sums, [1, 2, 3], 1)
report("size as long as the list", window_sums, [1, 2], 2)
report("one value, size 1", window_sums, [5], 1)
report("size longer than the list", window_sums, [1, 2], 3)
report("size much longer than the list", window_sums, [1, 2], 50)
report("empty list, size 1", window_sums, [], 1)
report("negative and fractional values", window_sums, [-1, 2.5, -3], 2)
report("repeated values", window_sums, [7, 7, 7], 2)
report("size 0", window_sums, [1], 0)
report("size 0, empty list", window_sums, [], 0)
report("size -1", window_sums, [1, 2, 3], -1)
report("size -5", window_sums, [1, 2, 3], -5)
report("size -1, empty list", window_sums, [], -1)
report("the input list after a call", input_after_a_call)
report("three equal calls", three_calls)
report("one size, two lists", one_size_two_lists)
report("a call after its earlier result was changed", changed_result)
report("ten thousand values, size 3", long_list, 3)
report("mean of three", mean, [1, 2, 3])
report("mean of two", mean, [1, 2])
report("mean of opposite values", mean, [-1, 1])
report("mean of an empty list", mean, [])
