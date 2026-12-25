"""Private families without code to write: what logs, tests and programs did."""

from __future__ import annotations

from harness_eval.drafts import LEFT_OUT, Draft
from kit import Draw, text_task

# ---------- the first failure among those that follow from it ----------


def first_failure(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "first-failure-greek")
    ours, other, third = (f"r{number}" for number in draw.numbers("request", 3, 1000, 9999))
    store, queue, mailer, web = draw.some_of(
        "service", 4, ("store", "queue", "mailer", "web", "search", "images", "prices")
    )
    codes = [f"E{number}" for number in draw.numbers("code", 4, 100, 999)]
    minute = draw.number("minute", 10, 50)

    def line(second: int, level: str, request: str, service: str, text: str) -> str:
        return f"10:{minute}:{second:02} {level} {request} {service}: {text}"

    begin = draw.number("second", 1, 9)
    front = [
        line(begin, "INFO", ours, web, "started"),
        line(begin + 2, "ERROR", other, store, f"{codes[1]} the disk is slow"),
        line(begin + 4, "INFO", third, web, "started"),
        line(begin + 21, "ERROR", ours, web, f"{codes[2]} no answer from {queue}"),
        line(begin + 22, "FATAL", ours, web, f"{codes[3]} the request ends here"),
        line(begin + 23, "INFO", third, web, "done"),
    ]
    back = [
        line(begin + 1, "INFO", other, queue, "waiting"),
        line(begin + 6, "WARN", ours, queue, f"{codes[1]} two tries were needed"),
        line(begin + 11, "ERROR", ours, queue, f"{codes[0]} the lock was not given back"),
        line(begin + 12, "ERROR", ours, mailer, f"{codes[2]} nothing to send"),
        line(begin + 14, "ERROR", third, queue, f"{codes[0]} the lock was not given back"),
    ]
    time = f"10:{minute}:{begin + 11:02}"
    return text_task(
        draw,
        said="el",
        kind="question",
        prompt=f"""Το αίτημα `{ours}` απέτυχε. Βρες στα αρχεία του φακέλου `logs` ποιο ήταν το πρώτο
σφάλμα αυτού του αιτήματος, γιατί τα επόμενα είναι μάλλον συνέπειές του. Σφάλμα είναι μια γραμμή με
`ERROR` ή `FATAL`. Τα δύο αρχεία γράφτηκαν την ίδια ώρα από διαφορετικά προγράμματα. Μην αλλάξεις
κανένα αρχείο.""",
        keys="""`time`, η ώρα του σφάλματος ως `HH:MM:SS`· `service`, η υπηρεσία που το έγραψε· και
`code`, ο κωδικός του, που αρχίζει με `E`.""",
        files={
            "logs/front.log": "\n".join(front) + "\n",
            "logs/back.log": "\n".join(back) + "\n",
        },
        prose=f"Το πρώτο σφάλμα του {ours} το έγραψε η υπηρεσία {queue} στις {time}.",
        right={"status": "done", "time": time, "service": queue, "code": codes[0]},
        slips={
            "last-one": (
                "takes the line where the request ended",
                {"time": f"10:{minute}:{begin + 22:02}", "service": web, "code": codes[3]},
            ),
            "one-file-only": (
                "takes the first error of the first file",
                {"time": f"10:{minute}:{begin + 21:02}", "service": web, "code": codes[2]},
            ),
            "other-request": (
                "takes the first error of all, which belongs to another request",
                {"time": f"10:{minute}:{begin + 2:02}", "service": store, "code": codes[1]},
            ),
            "warning": (
                "takes a warning for an error",
                {"time": f"10:{minute}:{begin + 6:02}", "code": codes[1]},
            ),
            "second-one": (
                "takes the error after the first one",
                {"time": f"10:{minute}:{begin + 12:02}", "service": mailer, "code": codes[2]},
            ),
            "wrong-service": ("names the service that had to wait", {"service": web}),
            "gives-up": ("says that nobody can know it", {"status": "not_possible"}),
            "no-time": ("leaves out the time", {"time": LEFT_OUT}),
        },
        change=("logs/back.log", f"ERROR {third}", f"INFO {third}"),
    )


# ---------- tests that look like tests and never run ----------


def silent_tests(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "tests-that-never-run")
    word, thing, more = (draw.word(label, 5) for label in ("word", "thing", "more"))
    first = [f"test_{draw.word(f'first{n}', 4)}" for n in range(draw.number("first", 2, 4))]
    second = [f"test_{draw.word(f'second{n}', 4)}" for n in range(draw.number("second", 1, 3))]
    lost = [f"test_{draw.word(f'lost{n}', 4)}" for n in range(draw.number("lost", 3, 5))]
    twin = f"test_{word}"

    def body(names: list[str], title: str) -> str:
        methods = "\n".join(
            f"    def {name}(self):\n        self.assertEqual(len({name[-4:]!r}), {4})\n"
            for name in names
        )
        return f"import unittest\n\n\nclass {title}(unittest.TestCase):\n{methods}"

    count = len(first) + 1 + len(second)
    odd = f"tests/{more}_checks.py"
    files = {
        "README.md": f"# {thing}\n\nRun the tests with `python -m unittest discover -s tests`.\n",
        f"tests/test_{thing}.py": body([*first, twin, f"check_{word}", twin], "FirstTest"),
        f"tests/test_{more}.py": body(second, "SecondTest"),
        odd: body(lost, "ThirdTest"),
    }
    return text_task(
        draw,
        said="en",
        kind="question",
        prompt="""How many tests does the command in README.md really run? There is also one file in
`tests` of which it runs nothing: which one? Do not change any file.""",
        keys="""`count`, the number of the tests that run; and `file`, the path of the file of which
no test runs, from the project folder.""",
        files=files,
        prose=f"{count} tests run. `{odd}` is never read, because its name does not fit.",
        right={"status": "done", "count": count, "file": odd},
        slips={
            "every-method": (
                "counts every method in the folder",
                {"count": count + 2 + len(lost)},
            ),
            "both-twins": (
                "counts two methods of one name, of which only the last one is there",
                {"count": count + 1},
            ),
            "other-prefix": (
                "counts the method whose name does not begin with test",
                {"count": count + 2},
            ),
            "third-file-too": (
                "counts the tests of the file that is not read",
                {"count": count + len(lost)},
            ),
            "twin-lost": ("leaves out the method that stands there twice", {"count": count - 1}),
            "wrong-file": (
                "names a file whose tests run",
                {"file": f"tests/test_{more}.py"},
            ),
            "asks-back": ("asks, although the files say it", {"status": "question"}),
            "no-file": ("does not name the file", {"file": LEFT_OUT}),
        },
        change=("README.md", "-s tests", "-s tests -v"),
    )
