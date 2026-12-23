# Voice

A voice note becomes a request, and an answer can come back as sound. Everything happens on this computer, with programs and models that
you have installed yourself. The harness downloads nothing and brings no model. Whenever something is missing or fails, you are asked to
write, or the answer stays text.

Both parts are off: the flags `voice.hear` and `voice.speak`.

## What you need

| For | One of these | Setting in `$APP_HOME/config/voice.json` |
|---|---|---|
| Understanding | [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (`whisper-cli`) and a model file | `{"kind": "whisper.cpp", "model": "/models/ggml-small.bin"}` |
| | MLX-Whisper (`mlx_whisper`) and a model folder | `{"kind": "mlx-whisper", "model": "/models/whisper-small-mlx"}` |
| | A server on this computer with `/v1/audio/transcriptions` | `{"kind": "server", "url": "http://127.0.0.1:9000", "model": "whisper-small"}` |
| Speaking | The voices of macOS | `{"kind": "system", "voices": {"el": "Melina", "en": "Samantha"}}` |
| | Piper with a voice file for each language | `{"kind": "piper", "voices": {"el": "/voices/el.onnx"}}` |
| | Kokoro (English only) | `{"kind": "kokoro", "model": "…", "voices_file": "…"}` |
| Voice notes of messengers | `ffmpeg`. A WAV file needs none | |

```json
{"hearing": [{"kind": "whisper.cpp", "model": "/models/ggml-small.bin"}], "speech": [{"kind": "system"}]}
```

The first one that is there is used. `status` says what is missing, and starts nothing for that.

## What happens to your voice

- **The sound is removed at once**, also after an error, a time-out or a kill. It lies only in `$APP_HOME/plugins/voice/tmp`, in a folder for you alone, while
  a program works on it. What a killed program left goes when the next one starts. It is in no log, no cache, no backup and no ledger. If it cannot be removed, you are told where it is.
- **A file is judged by its content** before a program sees it: WAV, Ogg with Opus or M4A, at most 60 seconds from a phone or a messenger, 10 minutes
  from this computer, 25 MiB. A film, a playlist or a damaged file is refused.
- **Programs of others** start without a shell, with a clean environment and a deadline, and what they started ends with them. A server is only
  used on `127.0.0.1`. A redirect is not followed.
- **You see what was understood** (`Άκουσα: «…»`). Until you say yes, a request that came as voice may only read and search, because a program can
  mishear "do not delete".

## Answers

`/voice auto` (as you write or speak), `/voice text`, `/voice audio`, for each chat. Code, tables and addresses are not read aloud: "Ο κώδικας είναι στο κείμενο."
A long answer is cut at a sentence, and the whole text is always there. The words go to the voice program in a file, never on its command line.

## Wake word

There is none, and nothing here opens the microphone. Whoever wants one starts `hear` from a program of their own; that program records, and decides when.

## For programs

`python -m harness_voice --app-home "$APP_HOME"`: one JSON request on each line, one answer on each line.

| Operation | Members | Answer |
|---|---|---|
| `status` | | what is there, and what is missing |
| `hear` | `data` (base64) or `path`, `from_channel` | `text`, `language`, `seconds`, `by` |
| `say` | `text`, `as_ogg` | `data` (base64), `form`, `words`, `language`, `by` |

A failure has `code`, `detail` (for a log, without words or names of files), `text_el` and `text_en` (for the person).

## What is tested

The programs in the tests are stand-ins, and the sounds are made and not recorded. So the tests show that a sound goes the right way and is gone
afterwards. How well a real model understands Greek is an open check for the owner: it needs an installed model.
