/**
 * One recording of the microphone of this phone. It is kept in the memory of the page alone, a minute at most, and the microphone is let go
 * the moment that it ends. No other service has a part in it: the sound goes to the computer of the owner or nowhere.
 */
import { RECORDING_SECONDS } from "@harness/bff/wire";
import workletUrl from "./recorder-worklet.js?url&no-inline";
import { isTrusted } from "./trust.ts";
import { wavOf } from "./wav.ts";

/**
 * Why there is no recording: the page has no secure address, the phone does not trust the certificate of the computer, the person or the phone says no, there is no microphone, or the server has a
 * newer page and no longer the part of this one that records.
 */
export type NoMicrophone =
  "needsHttps" | "untrusted" | "voiceRefused" | "voiceNoMicrophone" | "voiceOldPage";

/** Whether this page may ask for the microphone at all. A page without https may not. */
export const canRecord = (): boolean =>
  window.isSecureContext && navigator.mediaDevices !== undefined;

export class Refused extends Error {
  readonly why: NoMicrophone;
  constructor(why: NoMicrophone) {
    super(why);
    this.why = why;
  }
}

function whyNot(error: unknown): Refused {
  if (error instanceof Refused) return error;
  const name = error instanceof DOMException ? error.name : "";
  return new Refused(
    name === "NotAllowedError" || name === "SecurityError" ? "voiceRefused" : "voiceNoMicrophone",
  );
}

export class Recording {
  readonly #stream: MediaStream;
  readonly #context: AudioContext;
  readonly #samples: Float32Array;
  #length = 0;
  #isOver = false;

  private constructor(stream: MediaStream, context: AudioContext) {
    this.#stream = stream;
    this.#context = context;
    this.#samples = new Float32Array(Math.floor(context.sampleRate * RECORDING_SECONDS));
  }

  /** `heard` gets how loud each piece is, from 0 to 1, and how long the recording is by now. `full` is called once, at the end of the minute. */
  static async begin(
    heard: (loud: number, seconds: number) => void,
    full: () => void,
  ): Promise<Recording> {
    if (!canRecord()) throw new Refused("needsHttps");
    if (!(await isTrusted())) throw new Refused("untrusted");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (error) {
      throw whyNot(error);
    }
    const context = new AudioContext();
    const recording = new Recording(stream, context);
    try {
      await context.audioWorklet.addModule(workletUrl).catch(() => {
        throw new Refused("voiceOldPage");
      });
      const pieces = new AudioWorkletNode(context, "pieces", { numberOfOutputs: 0 });
      pieces.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        const loud = recording.#take(data);
        if (loud === null) return;
        heard(loud, recording.seconds);
        if (recording.#length === recording.#samples.length) full();
      };
      context.createMediaStreamSource(stream).connect(pieces);
      await context.resume();
    } catch (error) {
      recording.drop();
      throw whyNot(error);
    }
    return recording;
  }

  get seconds(): number {
    return this.#length / this.#context.sampleRate;
  }

  #take(piece: Float32Array): number | null {
    if (this.#isOver) return null;
    const room = piece.subarray(0, this.#samples.length - this.#length);
    if (room.length === 0) return null;
    this.#samples.set(room, this.#length);
    this.#length += room.length;
    let sum = 0;
    for (const sample of room) sum += sample * sample;
    return Math.min(1, Math.sqrt(sum / room.length) * 4);
  }

  /** Ends it and gives the sound as a WAV file. */
  end(): Uint8Array<ArrayBuffer> {
    const rate = this.#context.sampleRate;
    const sound = wavOf(this.#samples.subarray(0, this.#length), rate);
    this.drop();
    return sound;
  }

  /** Lets go of the microphone and of everything that was said. */
  drop(): void {
    if (this.#isOver) return;
    this.#isOver = true;
    for (const track of this.#stream.getTracks()) track.stop();
    this.#samples.fill(0);
    // intentionally ignored: a sound thread that is closed already is closed
    this.#context.close().catch(() => undefined);
  }
}
