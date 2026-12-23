import inspect

from case_report import report
from csvlite.parse import parse_line


def quote(field):
    if '"' in field or "," in field:
        return '"' + field.replace('"', '""') + '"'
    return field


def fields_of(i):
    return [f"v{i}", f'q,"{i}"', f"Ελλάδα {i % 5}", "", f"x{i % 7} y", f"a,b{i}"]


def two_hundred_lines():
    return [parse_line(",".join(quote(field) for field in fields_of(i))) for i in range(200)]


def one_call_then_the_next():
    return [parse_line("p,q"), parse_line("1,2"), parse_line("")]


def result_types():
    result = parse_line('a,"b"')
    return [type(result).__name__] + [type(field).__name__ for field in result]


def parameter_names():
    return list(inspect.signature(parse_line).parameters)


report("the example from the request", parse_line, 'a,"b,c",d')
report("doubled quotes inside a quoted field", parse_line, '"he said ""hi""",x')
report("numbers", parse_line, "1,2,3")
report("doubled quotes inside a quoted field with a comma", parse_line, 'x,"say ""a, b"" now",y')
report("quote in the middle of a plain field", parse_line, 'ab"c,d')
report("whole line quoted", parse_line, '"a,b"')
report("empty fields in the middle and at the end", parse_line, "a,b,")
report("empty fields in the middle", parse_line, "a,,c")
report("empty quoted field", parse_line, 'a,"",c')
report("spaces around fields", parse_line, "a, b ,c  ")
report("spaces before the first field", parse_line, "  a  ,b")
report("Greek quoted field with a comma", parse_line, '"Αθήνα, Ελλάδα",2026')
report("Greek quoted field in the middle", parse_line, 'Ψωμί,"Γάλα, 1 λτ",3')
report("space before a quoted field", parse_line, 'a, "b,c", d')
report("two spaces before a quoted field", parse_line, 'x,  "y, z"')
report("blank line", parse_line, "")
report("two hundred lines of mixed fields", two_hundred_lines)
report("one call, then the next", one_call_then_the_next)
report("types of the result", result_types)
report("parameter names", parameter_names)
