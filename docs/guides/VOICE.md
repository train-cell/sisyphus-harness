# Voice

A voice note becomes a request, and an answer can come back as sound. Everything happens on this computer, with programs and models that
you have installed yourself. The harness downloads nothing and brings no model. Whenever something is missing or fails, you are asked to
write, or the answer stays text.

Both parts are off until you turn them on: the switches `voice.hear` and `voice.speak`, on the page Settings, Voice, or with
`sisyphus flags set voice.hear on`. Five places use them: the terminal (`/speak` and Ctrl-T, see [CLI.md](CLI.md)), a sound file that a task reads ([CLI.md](CLI.md#sound-files)), the voice notes of WhatsApp and the answers to them, the large button of the phone
page, and the button "Read it aloud" beside every answer in the Studio and on a phone that may act for you. The program behind all of them is
`.venv/bin/python -m harness_voice`.

## What you need

| For | One of these | Setting in `$APP_HOME/config/voice.json` |
|---|---|---|
| Understanding | [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (`whisper-cli`) and a model file | `{"kind": "whisper.cpp", "model": "/models/ggml-small.bin"}` |
| | MLX-Whisper (`mlx_whisper`) and a model folder | `{"kind": "mlx-whisper", "model": "/models/whisper-small-mlx"}` |
| | A server on this computer with `/v1/audio/transcriptions` | `{"kind": "server", "url": "http://127.0.0.1:9000", "model": "whisper-small"}` |
| Speaking | The voices of macOS | `{"kind": "system", "voices": {"el": "Melina", "en": "Samantha"}}` |
| | Piper with a voice file for each language | `{"kind": "piper", "voices": {"el": "/voices/el.onnx"}}` |
| | Kokoro (English only) | `{"kind": "kokoro", "model": "…", "voices_file": "…"}` |
| Voice notes of messengers, and MP3, M4A and Ogg files | `ffmpeg`. A WAV file needs none | |

<!-- check: parse -->
```json
{"hearing": [{"kind": "whisper.cpp", "model": "/models/ggml-small.bin"}], "speech": [{"kind": "system"}]}
```

The first one that is there is used. When that is not the first one of the list, the message says so. `status` says what is missing, and starts
nothing for that. When the file itself is not right, each answer of the program says so, and it is read again for the next one.

- **The program** has to lie in `/usr/bin`, `/usr/local/bin` or `/opt/homebrew/bin`. A program that `pip`, `pipx` or `uv` has put into your home needs a link
  there, for example `ln -s ~/.local/bin/mlx_whisper /opt/homebrew/bin/`.
- **The model** can be named with what you know about it: `"model": {"path": "/models/ggml-small.bin", "license": "MIT", "sha256": "…"}`. The digest is what
  `.venv/bin/python -m harness_voice --digest /models/ggml-small.bin` says; it also works for a folder. Then the content is checked before it is used, and another
  content is refused. Without a digest nothing is checked, and `status` says `"is_checked": false`. The license is yours to look up: it is only written down.
- **The wall:** `sandbox-exec` of macOS, or `bwrap` on Linux (package `bubblewrap`). Without it no program starts.

## What happens to your voice

- **It does not leave this computer.** Every program runs behind a wall of the system without a network, not even to this computer itself. The one exception
  is the server that you name yourself: it is asked on `127.0.0.1` only, a redirect is not followed, and what it does with the sound is up to it.
- **The sound is removed at once**, also after an error, a time-out, a full disk or a kill. It lies only in `$APP_HOME/plugins/voice/tmp`, in a folder for you alone, while
  a program works on it. A voice note of WhatsApp lies in `$APP_HOME/gateways/whatsapp/tmp` too, until its words are there; after a kill the next start of the channel removes it. When the voice is killed, the guard of the program ends it and removes the sound. Only a kill in the moment between two programs
  leaves something, until the voice starts again. It is in no log, no cache, no backup and no ledger. If it cannot be removed, you are told where it is.
- **A file is judged by its content** before a program sees it: WAV, Ogg with Opus, M4A or MP3, at most 60 seconds from a phone or a messenger, 10 minutes
  from this computer, 25 MiB ([source](../../packages/voice/src/voice.ts)). A film, a playlist or a damaged file is refused. The length is measured again in the sound itself, because a file can lie.
  WebM, and the M4A that a browser records piece by piece, are not read.
- **Programs of others** start without a shell, with a clean environment and a deadline (5 minutes to understand, 1 minute for the rest). `ffmpeg` gets
  one reader, a few decoders and 512 MiB ([source](../../python/harness_voice/convert.py)). What they started ends with them, and all of it ends with the voice. A program that leaves its group on purpose is not followed.
- **You see what was understood** (`Άκουσα: «…»`), word for word. Only marks for noise like `[MUSIC]` are left out. A program can mishear "do not delete", so look
  at these words. On a page and in the terminal they only stand in the field, and nothing begins until you send them. **On WhatsApp the task begins with them
  at once**, right after it has shown them: it works in a copy of its own, so your project stays as it is until you take the work over, and a command that needs your yes still asks.
  A heard text is never an approval and never a command like `approve`: only the kernel decides those, from what you have typed. A spoken yes does not count: while something waits for one, the answer says to type it.

## Answers

`/voice auto` (as you write or speak), `/voice text`, `/voice audio`, for each chat. Code, tables and addresses are not read aloud: "Ο κώδικας είναι στο κείμενο."
On a page an answer is read only when you press for it, and a second press ends it. One answer speaks at a time. Of a long text the first 4,000 letters are read ([source](../../packages/bff/src/phone-wire.ts)), up to
the end of a sentence, and the page says so. The sound is made on this computer, played by the browser and kept nowhere.
A Greek answer has words in place of its numbers, because voices read them in different ways: `1.234,56 €` is "χίλια διακόσια τριάντα τέσσερα ευρώ και πενήντα έξι
λεπτά", `21 μέρες` is "είκοσι μία μέρες". The gender comes from the ending of the next word, so a rare word can get the wrong one. An English answer keeps its numbers.
A long answer is cut at a sentence, and the whole text is always there. The words go to the voice program in a file, never on its command line.

## Wake word

There is none. The microphone opens only when you press a key for it: the button of a page in your browser, or Ctrl-T in the terminal. Whoever wants a wake word starts `hear` from a program of their own; that program records, and decides when.

## For programs

`.venv/bin/python -m harness_voice --app-home "$APP_HOME"`: one JSON request on each line, one answer on each line.

| Operation | Members | Answer |
|---|---|---|
| `status` | | what is there, and what is missing |
| `hear` | `data` (base64) or `path`, `from_channel` | `text`, `language`, `seconds`, `by`, `passed_over` |
| `say` | `text`, `as_ogg` | `data` (base64), `form`, `words`, `language`, `by`, `passed_over` |

A failure has `code`, `detail` (for a log, without words or names of files), `text_el` and `text_en` (for the person).

## What is tested, and what you have to try

The programs in the tests are stand-ins, also the one that records in the terminal, and the sounds are made and not recorded: no test opens a microphone. So the tests show that a sound goes the right way and is gone
afterwards. No real speech model was ever started. The voice of macOS itself was tried once by hand, in both languages, and made a sound. To check them:

1. Install one program and one model, and write them into `$APP_HOME/config/voice.json`. `echo '{"id":"1","op":"status"}' | .venv/bin/python -m harness_voice --app-home "$APP_HOME"`
   must say `"missing": ""` for it, and a name for `wall`.
2. Record three notes with your phone: a Greek one, an English one and a mixed one with a "δεν" or a "not" in it. For each one:
   `echo '{"id":"1","op":"hear","path":"/whole/path/note.ogg","from_channel":true}' | .venv/bin/python -m harness_voice --app-home "$APP_HOME"`. The words must be yours, and `$APP_HOME/plugins/voice/tmp` empty.
3. `echo '{"id":"1","op":"say","text":"Πέρασαν 21 δοκιμές σε 3,5 λεπτά."}'` in the same way gives `data`; decode it with `base64 -d` into a file and listen to it. Above all this
   shows whether the program works behind the wall.
