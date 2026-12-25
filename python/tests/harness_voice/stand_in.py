#!/usr/bin/env python3.12
"""Stands in for whisper-cli, mlx_whisper, piper, kokoro-tts and ffmpeg. What it does stands in the
file that it is given as its model. What it was called with it keeps in `called.json` beside it."""

import json
import os
import socket
import subprocess
import sys
import time
import wave
from pathlib import Path

words = sys.argv[1:]
option = {words[at]: words[at + 1] for at in range(len(words) - 1)}
if "-i" in option:
    # ffmpeg has no model. What it does stands in the same file, which is found from its sound.
    places = (folder / "models" / "model.json" for folder in Path(option["-i"]).parents)
    model = next(place for place in places if place.is_file())
else:
    model = Path(option.get("-m") or option["--model"])
does = json.loads(model.read_text(encoding="utf-8"))
sound = Path(option["-f"]) if "-f" in option and "-i" not in option else None
if sound is None and "--output-dir" in option:
    sound = Path(words[0])
seen = {"words": words, "environment": dict(os.environ), "folder": str(Path.cwd())}
if sound is not None:
    with wave.open(str(sound)) as file:
        seen["sound"] = [file.getnchannels(), file.getframerate(), file.getnframes()]
if "--input-file" in option:
    seen["text"] = Path(option["--input-file"]).read_text(encoding="utf-8")
if "call" in does:
    try:
        socket.create_connection(("127.0.0.1", does["call"]), timeout=5).close()
        seen["network"] = "open"
    except OSError as problem:
        seen["network"] = type(problem).__name__
if "lock" in does:
    # A folder of its own that nobody may change, as some programs make for what they keep.
    Path("a-cache").mkdir()
    Path("a-cache", "kept").touch()
    Path("a-cache").chmod(0o500)
full = bytearray(does.get("eat", 0))
model.with_name("called.json").write_text(json.dumps(seen), encoding="utf-8")
if does.get("child"):
    child = subprocess.Popen(["/bin/sleep", "30"], stdout=subprocess.DEVNULL)
    model.with_name("child.part").write_text(str(child.pid))
    model.with_name("child.part").rename(model.with_name("child"))
time.sleep(does.get("sleep", 0))
if "--output-dir" in option and "say" in does:
    Path(option["--output-dir"], "heard.txt").write_text(does["say"], encoding="utf-8")
elif "--output-file" in option:
    with wave.open(option["--output-file"], "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(22050)
        file.writeframes(b"\1\0" * 22050)
else:
    print(does.get("say", "") * does.get("times", 1))
sys.exit(does.get("code", 0))
