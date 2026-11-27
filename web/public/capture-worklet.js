// Microphone → 16 kHz PCM16, in chunks, off the main thread.
//
// The context runs at the device's rate (often 48 kHz). A one-pole low-pass
// keeps what is above 8 kHz out, then linear interpolation resamples.

class Capture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { targetRate = 16000, chunk = 640 } = options.processorOptions ?? {};
    this.step = sampleRate / targetRate;
    this.alpha = 1 - Math.exp((-2 * Math.PI * 7000) / sampleRate);
    this.filtered = 0;
    this.last = 0;
    this.t = 0;
    this.out = new Int16Array(chunk);
    this.n = 0;
    this.energy = 0;
    this.count = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    const x = new Float32Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      this.filtered += this.alpha * (input[i] - this.filtered);
      x[i] = this.filtered;
      this.energy += input[i] * input[i];
    }
    this.count += input.length;

    const n = x.length;
    while (this.t < n - 1) {
      const i = Math.floor(this.t);
      const a = i < 0 ? this.last : x[i];
      const b = x[i + 1];
      const s = a + (b - a) * (this.t - i);
      this.out[this.n++] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
      if (this.n === this.out.length) {
        const pcm = this.out.buffer.slice(0);
        this.port.postMessage({ pcm, level: Math.sqrt(this.energy / this.count) }, [pcm]);
        this.n = 0;
        this.energy = 0;
        this.count = 0;
      }
      this.t += this.step;
    }
    this.t -= n;
    this.last = x[n - 1];
    return true;
  }
}

registerProcessor("capture", Capture);
