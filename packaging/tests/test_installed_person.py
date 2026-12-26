"""What a person does with the installed program: the interface in the terminal, a model server of
this computer, a plugin (plan H14 P7, card M8.1)."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest
from at_a_terminal import AtATerminal
from installed import Computer

from conftest import short_home


@pytest.fixture
def quiet(computer: Computer, tmp_path: Path) -> dict[str, str]:
    """A home of its own, whose kernel reads the load of the computer from this folder: a trial
    waits while the computer is busy, and nobody knows what else works here when this runs."""
    (tmp_path / "proc").mkdir()
    (tmp_path / "sys" / "class" / "power_supply").mkdir(parents=True)
    memory = "MemTotal: 16777216 kB\nMemAvailable: 12582912 kB\n"
    (tmp_path / "proc" / "meminfo").write_text(memory, encoding="utf-8")
    (tmp_path / "proc" / "loadavg").write_text("0.10 0.05 0.01 1/500 12345\n", encoding="utf-8")
    home = short_home() / "home"
    return {**computer.environment, "HARNESS_SENSORS": str(tmp_path), "APP_HOME": str(home)}


def test_the_interface_opens_in_a_terminal_and_closes(computer: Computer) -> None:
    folder = computer.life.person
    with AtATerminal(computer.command("--no-banner"), computer.environment, folder) as terminal:
        terminal.reads("/help")
        terminal.types("/quit\r")
        assert terminal.ends() == 0, terminal.shown[-1500:]


def test_a_model_server_of_this_computer_is_set_up(computer: Computer) -> None:
    address = "http://127.0.0.1:9/v1"
    done = computer.run("models", "add", "mine", "small-model", "--address", address)
    assert done.returncode == 0, (done.stdout, done.stderr)
    settings = computer.life.app_home / "config" / "models.json"
    written = json.loads(settings.read_text(encoding="utf-8"))
    (provider,) = [one for one in written["providers"] if one["id"] == "mine"]
    assert provider["base_url"] == address and provider["secret"] is None
    assert "small-model" in computer.run("models").stdout


def test_a_sample_plugin_goes_to_the_gate(computer: Computer, quiet: dict[str, str]) -> None:
    sample = computer.life.person / "το πρόσθετό μου"
    shutil.copytree(computer.version / "templates" / "organs" / "toolpack_template", sample)
    command = computer.command("plugin", "add", str(sample), "--license", "MIT")
    with AtATerminal(command, quiet, computer.life.person) as terminal:
        # A fresh installation takes no new part before the person has allowed new parts.
        assert terminal.ends() != 0 and "ERR_GROWTH_OFF" in terminal.shown
    allowed = AtATerminal(computer.command("evolve", "on"), quiet, computer.life.person)
    with allowed as terminal:
        assert terminal.ends() == 0, terminal.shown[-1500:]
    with AtATerminal(command, quiet, computer.life.person) as terminal:
        terminal.reads("Add this plugin with these rights?")
        terminal.types("y\r")
        assert terminal.ends() == 0, terminal.shown[-1500:]
        assert "toolpack-template" in terminal.shown
