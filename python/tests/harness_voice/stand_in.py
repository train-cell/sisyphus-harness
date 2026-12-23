#!/usr/bin/env python3.12
"""Stands in for whisper-cli, mlx_whisper, piper and kokoro-tts. What it does stands in the file
that it is given as its model. What it was called with it keeps in `called.json` beside it."""

import json
import os
import subprocess
import sys
import time
import wave
from pathlib import Path

words = sys.argv[1:]
option = {words[at]: words[at + 1] for at in range(len(words) - 1)}
model = Path(option.get("-m") or option["--model"])
does = json.loads(model.read_text(encoding="utf-8"))
sound = Path(option["-f"]) if "-f" in option else None
if sound is None and "--output-dir" in option:
    sound = Path(words[0])
seen = {"words": words, "environment": dict(os.environ), "folder": str(Path.cwd())}
if sound is not None:
    with wave.open(str(sound)) as file:
        seen["sound"] = [file.getnchannels(), file.getframerate(), file.getnframes()]
if "--input-file" in option:
    seen["text"] = Path(option["--input-file"]).read_text(encoding="utf-8")
model.with_name("called.json").write_text(json.dumps(seen), encoding="utf-8")
if does.get("child"):
    child = subprocess.Popen(["/bin/sleep", "30"], stdout=subprocess.DEVNULL)
    model.with_name("child").write_text(str(child.pid))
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
