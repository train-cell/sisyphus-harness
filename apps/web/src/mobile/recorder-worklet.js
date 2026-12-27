/* Runs beside the page, in the sound thread of the browser: it hands every piece of the microphone to the page, and keeps nothing. */
const PIECE = 2048;

class Pieces extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(PIECE);
    this.filled = 0;
  }

  process([input]) {
    const channel = input?.[0];
    if (channel !== undefined)
      for (const sample of channel) {
        this.piece[this.filled] = sample;
        this.filled += 1;
        if (this.filled === PIECE) {
          this.port.postMessage(this.piece);
          this.piece = new Float32Array(PIECE);
          this.filled = 0;
        }
      }
    return true;
  }
}

registerProcessor("pieces", Pieces);
