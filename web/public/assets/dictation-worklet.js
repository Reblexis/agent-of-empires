// Turns the microphone's sound into 16-bit chunks of a tenth of a second (src/lib/dictation.ts).
class Dictation extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(sampleRate / 10);
    this.filled = 0;
    this.power = 0;
  }
  process([input]) {
    for (const sample of input[0] ?? []) {
      this.power += sample * sample;
      this.chunk[this.filled++] = Math.max(-1, Math.min(1, sample)) * 0x7fff;
      if (this.filled < this.chunk.length) continue;
      const level = Math.sqrt(this.power / this.filled);
      this.port.postMessage({ pcm: this.chunk.buffer, level }, [this.chunk.buffer]);
      this.chunk = new Int16Array(sampleRate / 10);
      this.filled = 0;
      this.power = 0;
    }
    return true;
  }
}
registerProcessor("dictation", Dictation);
