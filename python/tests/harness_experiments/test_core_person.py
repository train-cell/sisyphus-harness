"""The person of suite B who asks about code (plan §11.5 G2), with the real program and a kernel.

stands in: the played model behind its address, for a real one, which would cost money.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import alone, kernel_binary, serving, short_base
from harness_experiments.pilot.person import Person

MODEL = {"id": "small-strays", "heeds": ["Used by:"]}


def test_who_calls_a_function_is_known_from_the_index_and_not_from_the_model(
    tmp_path: Path,
) -> None:
    base, binary = short_base(f"code-{os.getpid()}"), kernel_binary(("debug",))
    with alone(tmp_path / "out", base), serving(tmp_path / "home", base, binary) as (home, system):
        person = Person(home, system, tmp_path / "person", binary)
        person.begins()
        found = person.works(1, "weak", MODEL, "right", language="go")
        assert (found.state, found.is_told, found.work) == ("succeeded", True, "weak")
        # The same model without the words of the index has nobody to name.
        deaf = {**MODEL, "heeds": ["No index says this"]}
        lost = person.works(2, "weak", deaf, "right", language="go")
        assert (lost.state, lost.is_told) == ("failed", False)
        # The other work stays the one of the shop.
        usual = person.works(3, "usual", MODEL, "right", language="go")
        assert (usual.state, usual.is_told) == ("succeeded", False)
        with pytest.raises(ExperimentError, match="ERR_PILOT_LANGUAGE"):
            person.works(4, "weak", MODEL, "right", language="zig")
