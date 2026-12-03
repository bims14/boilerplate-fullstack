export const yandexSampleRate = 44100

export function pcmBase64(pcm: ArrayBuffer) {
  const bytes = new Uint8Array(pcm)
  let value = ''
  for (const byte of bytes) value += String.fromCharCode(byte)
  return btoa(value)
}

export function decodePCM(encoded: string) {
  const bytes = atob(encoded)
  if (bytes.length % 2 || bytes.length > 2 * 1024 * 1024) throw new Error('Некорректное аудио Яндекса')
  const view = new DataView(new ArrayBuffer(bytes.length))
  for (let i = 0; i < bytes.length; i++) view.setUint8(i, bytes.charCodeAt(i))
  const samples = new Float32Array(bytes.length / 2)
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768
  return samples
}

// Scheduling PCM avoids a separate HTMLAudioElement for every streamed chunk.
// pause retains unplayed PCM so background noise can safely resume an offer.
export class YandexAudioPlayer {
  private queue: { samples: Float32Array; start: number; source: AudioBufferSourceNode }[] = []
  private held: Float32Array[] = []
  private paused = false
  private tail = 0
  private startTimers = new Set<ReturnType<typeof setTimeout>>()
  constructor(private context: AudioContext) {}

  get remaining() {
    return (
      this.held.reduce((n, samples) => n + samples.length / yandexSampleRate, 0) +
      Math.max(0, this.tail - this.context.currentTime)
    )
  }
  get pendingOutputStarts() {
    return this.startTimers.size > 0
  }

  append(samples: Float32Array, onAudibleStart?: (performanceTime: number) => void) {
    if (!samples.length) return
    if (this.remaining + samples.length / yandexSampleRate > 90)
      throw new Error('Переполнен буфер озвучки Яндекса')
    if (this.paused) {
      this.held.push(samples)
      return
    }
    const buffer = this.context.createBuffer(1, samples.length, yandexSampleRate)
    buffer.copyToChannel(new Float32Array(samples), 0)
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.context.destination)
    const start = Math.max(this.context.currentTime + 0.015, this.tail)
    const entry = { samples, start, source }
    this.queue.push(entry)
    source.onended = () => {
      this.queue = this.queue.filter((item) => item !== entry)
      source.disconnect()
    }
    source.start(start)
    this.tail = start + buffer.duration
    const soundOffset = samples.findIndex((value) => Math.abs(value) > 0.0001)
    if (onAudibleStart && soundOffset >= 0) {
      const audibleTime = start + soundOffset / yandexSampleRate
      const timestamp = this.context.getOutputTimestamp?.()
      const performanceTime =
        timestamp &&
        typeof timestamp.performanceTime === 'number' &&
        timestamp.performanceTime > 0 &&
        typeof timestamp.contextTime === 'number'
          ? timestamp.performanceTime + (audibleTime - timestamp.contextTime) * 1000
          : performance.now() +
            (audibleTime -
              this.context.currentTime +
              (this.context.baseLatency || 0) +
              (this.context.outputLatency || 0)) *
              1000
      const timer = setTimeout(
        () => {
          this.startTimers.delete(timer)
          if (this.context.state === 'suspended' || this.context.state === 'closed') return
          onAudibleStart(performanceTime)
        },
        Math.max(0, performanceTime - performance.now()),
      )
      this.startTimers.add(timer)
    }
  }

  pause() {
    this.startTimers.forEach(clearTimeout)
    this.startTimers.clear()
    if (this.paused) return
    this.paused = true
    const now = this.context.currentTime
    for (const item of this.queue) {
      const offset = Math.max(0, Math.floor((now - item.start) * yandexSampleRate))
      if (offset < item.samples.length) this.held.push(item.samples.slice(offset))
      item.source.onended = null
      item.source.stop()
      item.source.disconnect()
    }
    this.queue = []
    this.tail = now
  }

  resume() {
    if (!this.paused) return
    this.paused = false
    const held = this.held
    this.held = []
    for (const samples of held) this.append(samples)
  }

  clear() {
    this.pause()
    this.held = []
    this.paused = false
    this.tail = this.context.currentTime
  }
}
