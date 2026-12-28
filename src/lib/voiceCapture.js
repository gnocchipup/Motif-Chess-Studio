// Send mono PCM to the recognizer in batches. No playback or recording.
class VoiceCapture extends AudioWorkletProcessor {
  buffer = new Float32Array(4096);
  offset = 0;

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.buffer[this.offset++] = sample;
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('motif-voice', VoiceCapture);
