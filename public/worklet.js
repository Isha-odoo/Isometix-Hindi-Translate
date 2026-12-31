// Downsamples incoming audio to 16 kHz 16-bit mono and emits 100 ms chunks.
class Pcm16 extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0;
    this.sum = 0;
    this.n = 0;
    this.out = new Int16Array(1600);
    this.len = 0;
  }
  process(inputs) {
    const ch = inputs[0];
    if (!ch.length) return true;
    for (let i = 0; i < ch[0].length; i++) {
      let s = 0;
      for (const c of ch) s += c[i];
      this.sum += s / ch.length;
      this.n++;
      if (++this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const v = Math.max(-1, Math.min(1, this.sum / this.n));
        this.out[this.len++] = v * 0x7fff;
        this.sum = 0;
        this.n = 0;
        if (this.len === this.out.length) {
          this.port.postMessage(this.out.slice().buffer);
          this.len = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm16', Pcm16);
