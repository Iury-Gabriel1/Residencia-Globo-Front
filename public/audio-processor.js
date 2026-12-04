// AudioWorklet processor for real-time audio capture and PCM16 encoding
// This replaces the deprecated ScriptProcessorNode

const TARGET_SAMPLE_RATE = 24000;

class AudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(0);
    this.acceptingAudio = true;
    this.port.onmessage = (event) => {
      if (event.data === 'flush') {
        this.flush();
        this.acceptingAudio = false;
        this.port.postMessage({ type: 'flush-complete' });
      }
    };
  }

  process(inputs, outputs) {
    if (!this.acceptingAudio) return true;
    const input = inputs[0];
    if (input.length > 0) {
      const channelData = input[0];
      // Resample from AudioContext sample rate to target sample rate
      const resampled = this.resample(channelData);
      this.buffer = this.concatBuffers(this.buffer, resampled);
      
      // Send chunks of 4096 samples (about 170ms at 24kHz)
      while (this.buffer.length >= 4096) {
        const chunk = this.buffer.slice(0, 4096);
        this.buffer = this.buffer.slice(4096);
        const pcm16 = this.encodePcm16(chunk);
        this.port.postMessage(pcm16, [pcm16]);
      }
    }
    return true; // Keep processor alive
  }

  resample(input) {
    const inputSampleRate = sampleRate;
    const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
    const outputLength = Math.floor(input.length / ratio);
    if (outputLength === 0) return new Float32Array(0);
    
    const output = new Float32Array(outputLength);
    for (let i = 0; i < outputLength; i++) {
      const sourceIndex = i * ratio;
      const lowerIndex = Math.floor(sourceIndex);
      const upperIndex = Math.min(lowerIndex + 1, input.length - 1);
      const fraction = sourceIndex - lowerIndex;
      output[i] = input[lowerIndex] * (1 - fraction) + input[upperIndex] * fraction;
    }
    return output;
  }

  concatBuffers(buf1, buf2) {
    const result = new Float32Array(buf1.length + buf2.length);
    result.set(buf1, 0);
    result.set(buf2, buf1.length);
    return result;
  }

  encodePcm16(float32Array) {
    const int16Array = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i++) {
      const sample = Math.max(-1, Math.min(1, float32Array[i]));
      int16Array[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    return int16Array.buffer;
  }

  flush() {
    if (this.buffer.length > 0) {
      const pcm16 = this.encodePcm16(this.buffer);
      this.port.postMessage(pcm16, [pcm16]);
      this.buffer = new Float32Array(0);
    }
  }
}

registerProcessor('audio-processor', AudioProcessor);