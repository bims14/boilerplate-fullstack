// Capture never depends on output playback. AudioContext is explicitly 44.1 kHz.
class YandexPCM extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new ArrayBuffer(4096)
    this.view = new DataView(this.buffer)
    this.offset = 0
  }
  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!channel) return true
    for (const sample of channel) {
      const value = Number.isFinite(sample) ? Math.min(1, Math.max(-1, sample)) : 0
      this.view.setInt16(this.offset, Math.round(value * (value < 0 ? 32768 : 32767)), true)
      this.offset += 2
      if (this.offset === this.buffer.byteLength) {
        this.port.postMessage(this.buffer, [this.buffer])
        this.buffer = new ArrayBuffer(4096)
        this.view = new DataView(this.buffer)
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('yandex-pcm', YandexPCM)
