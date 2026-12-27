//! The worst answer is `is_complete` although a caller is missing. Each case here has a caller. The graph finds it, or says that it does
//! not know everything.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Case, open};

const PYTHON: [Case; 30] = [
    (
        "run",
        "b.py",
        &[
            ("a.py", "def run(): ...\n"),
            (
                "b.py",
                "class Jobs:\n    run = None\n\ndef x(a):\n    a.jobs.run()\n",
            ),
        ],
    ),
    (
        "Money.__add__",
        "b.py",
        &[
            ("a.py", "class Money:\n    def __add__(self, other): ...\n"),
            (
                "b.py",
                "from a import Money\n\ndef x():\n    return Money() + Money()\n",
            ),
        ],
    ),
    (
        "Money.__init__",
        "b.py",
        &[
            ("a.py", "class Money:\n    def __init__(self): ...\n"),
            (
                "b.py",
                "from a import Money\n\ndef x():\n    return Money()\n",
            ),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("a.py", "def run(): ...\n"),
            ("b.py", "import a\n\ndef x():\n    vars(a)['run']()\n"),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("a.py", "def run(): ...\n"),
            (
                "b.py",
                "import a\nfrom operator import attrgetter\n\ndef x():\n    f = attrgetter('run')(a)\n    f()\n",
            ),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("a.py", "class A:\n    def run(self): ...\n"),
            (
                "b.py",
                "from operator import methodcaller\n\ndef x(a):\n    return list(map(methodcaller('run'), a))\n",
            ),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("a.py", "def run(): ...\n"),
            ("b.py", "import a\n\ndef x():\n    a.__dict__['run']()\n"),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("a.py", "def run(): ...\n"),
            (
                "b.py",
                "import a\n\nTABLE = {'run': a.run}\n\ndef x(k):\n    f = TABLE[k]\n    f()\n",
            ),
        ],
    ),
    (
        "price",
        "b.py",
        &[
            (
                "a.py",
                "class A:\n    @property\n    def price(self): ...\n",
            ),
            ("b.py", "def x(a):\n    return a.price\n"),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("a.py", "def run(): ...\n"),
            (
                "b.py",
                "try:\n    from a import run\nexcept ImportError:\n    run = None\n\ndef x():\n    run()\n",
            ),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("a.py", "def run(): ...\n"),
            ("b.py", "import a as run\n\ndef x():\n    run.run()\n"),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("a.py", "def run(): ...\n"),
            ("b.py", "import a\nb = a\n\ndef x():\n    b.run()\n"),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("a.py", "def run(): ...\n"),
            (
                "b.py",
                "from mock import patch\n\ndef x():\n    with patch('a.run'):\n        pass\n",
            ),
        ],
    ),
    (
        "Base.save",
        "b.py",
        &[
            ("a.py", "class Base:\n    def save(self): ...\n"),
            (
                "b.py",
                "from a import Base\n\nclass Child(Base):\n    def go(self):\n        self.save()\n",
            ),
        ],
    ),
    (
        "Base.save",
        "b.py",
        &[
            ("a.py", "class Base:\n    def save(self): ...\n"),
            (
                "b.py",
                "from a import Base\n\nclass Child(Base):\n    def save(self):\n        super().save()\n",
            ),
        ],
    ),
    (
        "run",
        "b.py",
        &[
            ("lib/a.py", "def run(): ...\n"),
            (
                "b.py",
                "from othername.a import run\n\ndef x():\n    run()\n",
            ),
        ],
    ),
    (
        "open",
        "b.py",
        &[
            ("a.py", "class Vault:\n    def open(self): ...\n"),
            ("b.py", "import path\n\ndef x(path):\n    path.open()\n"),
        ],
    ),
    (
        "open",
        "b.py",
        &[
            ("a.py", "class Vault:\n    def open(self): ...\n"),
            (
                "b.py",
                "import path\n\ndef x(all):\n    for path in all:\n        path.open()\n",
            ),
        ],
    ),
    (
        "open",
        "b.py",
        &[
            ("a.py", "class Vault:\n    def open(self): ...\n"),
            (
                "b.py",
                "import path\n\ndef x(all):\n    with all as path:\n        path.open()\n",
            ),
        ],
    ),
    (
        "RATES",
        "b.py",
        &[
            ("a.py", "RATES = {}\n"),
            (
                "b.py",
                "from tools import load\n\nmodule = load('a')\n\ndef x():\n    return module.RATES\n",
            ),
        ],
    ),
    (
        "rates",
        "b.py",
        &[
            ("a.py", "rates = {}\n"),
            (
                "b.py",
                "from tools import load\n\nmodule = load('a')\n\ndef x():\n    return module.rates\n",
            ),
        ],
    ),
    // A value with the name of the module or of the class from which it comes.
    (
        "Job.run",
        "b.py",
        &[
            (
                "jobs.py",
                "class Job:\n    def run(self): ...\n\ndef run(): ...\n",
            ),
            ("b.py", "import jobs\n\ndef x(jobs):\n    jobs.run()\n"),
        ],
    ),
    (
        "Job.run",
        "b.py",
        &[
            (
                "jobs.py",
                "class Job:\n    def run(self): ...\n\ndef run(): ...\n",
            ),
            (
                "b.py",
                "import jobs\n\ndef x():\n    for jobs in jobs.all():\n        jobs.run()\n",
            ),
        ],
    ),
    (
        "Vault.open",
        "b.py",
        &[
            (
                "a.py",
                "class Door:\n    def open(self): ...\n\nclass Vault:\n    def open(self): ...\n",
            ),
            (
                "b.py",
                "from a import Door\n\ndef x(Door):\n    Door.open()\n",
            ),
        ],
    ),
    // A module whose name is a value of TypeScript.
    (
        "log",
        "b.py",
        &[
            ("a.py", "class Vault:\n    def log(self): ...\n"),
            (
                "b.py",
                "from tools import *\n\ndef x():\n    console.log()\n",
            ),
        ],
    ),
    // The type of the call has the method from above, and another type with its name has one of its own.
    (
        "Base.open",
        "b.py",
        &[
            ("a.py", "class Vault:\n    def open(self): ...\n"),
            ("base.py", "class Base:\n    def open(self): ...\n"),
            (
                "b.py",
                "from base import Base\n\nclass Vault(Base):\n    def x(self):\n        self.open()\n",
            ),
        ],
    ),
    // `case` gives a name to a part of the value.
    (
        "Job.run",
        "b.py",
        &[
            (
                "jobs.py",
                "class Job:\n    def run(self): ...\n\ndef run(): ...\n",
            ),
            (
                "b.py",
                "import jobs\n\ndef x(y):\n    match y:\n        case [jobs]:\n            jobs.run()\n",
            ),
        ],
    ),
    (
        "Job.run",
        "b.py",
        &[
            (
                "jobs.py",
                "class Job:\n    def run(self): ...\n\ndef run(): ...\n",
            ),
            (
                "b.py",
                "import jobs\n\ndef x(y):\n    match y:\n        case [1, *jobs]:\n            jobs.run()\n",
            ),
        ],
    ),
    (
        "Job.run",
        "b.py",
        &[
            (
                "jobs.py",
                "class Job:\n    def run(self): ...\n\ndef run(): ...\n",
            ),
            (
                "b.py",
                "import jobs\n\ndef x(y):\n    match y:\n        case int() as jobs:\n            jobs.run()\n",
            ),
        ],
    ),
    // Both stand in one file, each in another class.
    (
        "Base.open",
        "b.py",
        &[
            ("base.py", "class Base:\n    def open(self): ...\n"),
            (
                "b.py",
                "from base import Base\n\nclass A:\n    class Meta:\n        def open(self): ...\n        def x(self): self.open()\n\nclass B:\n    class Meta(Base):\n        def x(self): self.open()\n",
            ),
        ],
    ),
];

#[test]
fn a_caller_in_python_is_found_or_the_answer_is_open() {
    // An operator, two names that are looked up in a table, and a variable that a value could have as well.
    assert_eq!(open(&PYTHON), [1, 3, 6, 20]);
}
