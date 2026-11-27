import { INPUT_SAMPLE_RATE, OUTPUT_SAMPLE_RATE } from "../../src/protocol.js";

/** Starts the microphone. Calls `onChunk` with 16 kHz PCM16 and `onLevel`
 *  with its loudness, 0 to 1. Returns a function that stops it. */
export async function startMicrophone(
  onChunk: (pcm16: ArrayBuffer) => void,
  onLevel: (level: number) => void,
): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const context = new AudioContext();
  await context.audioWorklet.addModule("/capture-worklet.js");
  const source = context.createMediaStreamSource(stream);
  const capture = new AudioWorkletNode(context, "capture", {
    processorOptions: { targetRate: INPUT_SAMPLE_RATE, chunk: INPUT_SAMPLE_RATE / 25 },
  });
  capture.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
    onChunk(event.data.pcm);
    onLevel(Math.min(1, event.data.level * 4));
  };
  // Pulled through a muted output: the person does not hear themselves.
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(capture).connect(mute).connect(context.destination);
  return () => {
    for (const track of stream.getTracks()) track.stop();
    void context.close();
    onLevel(0);
  };
}

/** Plays 24 kHz PCM16 chunks back to back, and stops at once when asked. */
export class Player {
  private context: AudioContext | undefined;
  private next = 0;
  private readonly playing = new Set<AudioBufferSourceNode>();

  play(chunk: ArrayBuffer): void {
    this.context ??= new AudioContext();
    const context = this.context;
    const samples = new Int16Array(chunk, 0, Math.floor(chunk.byteLength / 2));
    if (samples.length === 0) return;
    const buffer = context.createBuffer(1, samples.length, OUTPUT_SAMPLE_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) channel[i] = (samples[i] ?? 0) / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const at = Math.max(context.currentTime + 0.03, this.next);
    source.start(at);
    this.next = at + buffer.duration;
    this.playing.add(source);
    source.onended = () => this.playing.delete(source);
  }

  /** The person spoke over the model: drop what is queued. */
  stop(): void {
    for (const source of this.playing) source.stop();
    this.playing.clear();
    this.next = 0;
  }

  get speaking(): boolean {
    return this.playing.size > 0;
  }
}
