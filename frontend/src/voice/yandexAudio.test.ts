import { afterEach, expect, it, vi } from 'vitest'
import { YandexAudioPlayer } from './yandexAudio'
afterEach(() => vi.useRealTimers())
function audio() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = []
  const context = {
    currentTime: 0,
    baseLatency: 0.02,
    outputLatency: 0.01,
    destination: {},
    createBuffer: (_channels: number, size: number, rate: number) => ({
      duration: size / rate,
      copyToChannel: vi.fn(),
    }),
    createBufferSource: () => {
      const s = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), onended: null }
      sources.push(s)
      return s
    },
  }
  return { player: new YandexAudioPlayer(context as unknown as AudioContext), sources }
}
it('reports sound only at scheduled output, including queued audio and output latency', () => {
  vi.useFakeTimers()
  const { player } = audio(),
    heard = vi.fn()
  player.append(new Float32Array(4410).fill(0.1))
  player.append(new Float32Array(4410).fill(0.1), heard)
  vi.advanceTimersByTime(140)
  expect(heard).not.toHaveBeenCalled()
  vi.advanceTimersByTime(10)
  expect(heard).toHaveBeenCalledOnce()
})
it('never reports a cancelled or all-silence response as heard', () => {
  vi.useFakeTimers()
  const { player } = audio(),
    heard = vi.fn()
  player.append(new Float32Array(4410), heard)
  vi.advanceTimersByTime(100)
  expect(heard).not.toHaveBeenCalled()
  player.append(new Float32Array(4410).fill(0.1), heard)
  player.clear()
  vi.advanceTimersByTime(1000)
  expect(heard).not.toHaveBeenCalled()
})
