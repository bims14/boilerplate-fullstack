import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useVADRecognition } from './useVADRecognition'
import { speechDefaults } from './speech'
import type { RecognitionOptions } from './useRecognition'
const mic = vi.hoisted(() => ({
  options: {} as Record<string, unknown>,
  start: vi.fn(async () => {}),
  pause: vi.fn(async () => {}),
}))
vi.mock('@ricky0123/vad-react', () => ({
  useMicVAD: (options: Record<string, unknown>) => {
    mic.options = options
    return { loading: false, errored: false, start: mic.start, pause: mic.pause }
  },
}))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.useRealTimers()
})
const event = (name: string, ...args: unknown[]) =>
  (mic.options[name] as (...args: unknown[]) => void)(...args)
async function setup(mode: 'fast' | 'conversation' = 'fast') {
  vi.useFakeTimers()
  const track = { stop: vi.fn(), readyState: 'live' }
  const media = { getTracks: () => [track], getAudioTracks: () => [track] }
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => media) } })
  const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ text: 'Дима, бери', stt_ms: 10 }) }))
  vi.stubGlobal('fetch', fetcher)
  const final = vi.fn(),
    onEnd = vi.fn(),
    onSpeechStart = vi.fn(),
    onSpeechEnd = vi.fn()
  const options: RecognitionOptions = {
    continuous: true,
    onEnd,
    onSpeechStart,
    onSpeechEnd,
    endpointMode: () => mode,
  }
  const hook = renderHook(() => useVADRecognition(speechDefaults))
  await act(async () => hook.result.current.start(final, options))
  return { ...hook, final, fetcher, onEnd, onSpeechStart, onSpeechEnd, track }
}
async function silence(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
it('submits a short command at the VAD endpoint instead of waiting ten seconds', async () => {
  const s = await setup()
  expect(s.result.current.status).toBe('listening')
  expect(mic.options).toMatchObject({
    redemptionMs: 700,
    preSpeechPadMs: 1000,
    submitUserSpeechOnPause: false,
  })
  act(() => event('onSpeechStart'))
  const samples = new Float32Array(16000).fill(0.1)
  act(() => event('onSpeechEnd', samples))
  await silence()
  expect(s.final).toHaveBeenCalledWith('Дима, бери')
  expect(s.fetcher).toHaveBeenCalledOnce()
  expect(mic.pause).not.toHaveBeenCalled()
  expect(samples.every((sample) => sample === 0)).toBe(true)
})
it('merges a pause inside a longer phrase and submits only after conversation silence', async () => {
  const s = await setup('conversation')
  act(() => event('onSpeechStart'))
  act(() => event('onSpeechEnd', new Float32Array(16000).fill(0.1)))
  await silence(500)
  expect(s.fetcher).not.toHaveBeenCalled()
  act(() => event('onSpeechStart'))
  await silence(15000)
  expect(s.onEnd).not.toHaveBeenCalled()
  expect(s.fetcher).not.toHaveBeenCalled()
  act(() => event('onSpeechEnd', new Float32Array(16 * 16000).fill(0.1)))
  await silence(699)
  expect(s.fetcher).not.toHaveBeenCalled()
  await silence(1)
  expect(s.fetcher).toHaveBeenCalledOnce()
  expect(s.final).toHaveBeenCalledOnce()
})
it('keeps the next command captured while the wake-word segment awaits STT', async () => {
  const s = await setup()
  let resolve!: (value: { ok: boolean; json: () => Promise<{ text: string; stt_ms: number }> }) => void
  s.fetcher.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  act(() => event('onSpeechStart'))
  act(() => event('onSpeechEnd', new Float32Array(16000).fill(0.1)))
  await silence()
  act(() => event('onSpeechStart'))
  act(() => event('onSpeechEnd', new Float32Array(16000).fill(0.2)))
  await silence()
  expect(s.fetcher).toHaveBeenCalledOnce()
  expect(s.final).not.toHaveBeenCalled()
  await act(async () => resolve({ ok: true, json: async () => ({ text: 'Дима', stt_ms: 10 }) }))
  expect(s.fetcher).toHaveBeenCalledTimes(2)
  expect(s.final.mock.calls.map(([text]) => text)).toEqual(['Дима', 'Дима, бери'])
  expect(mic.pause).not.toHaveBeenCalled()
})
it('aborts late STT and releases the microphone when disabled', async () => {
  const s = await setup()
  let resolve!: (value: { ok: boolean; json: () => Promise<{ text: string; stt_ms: number }> }) => void
  let signal: AbortSignal | undefined
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, options) => {
      signal = options.signal
      return new Promise((done) => {
        resolve = done
      })
    }),
  )
  await act(async () => {
    await (mic.options.getStream as () => Promise<unknown>)()
  })
  act(() => event('onSpeechStart'))
  act(() => event('onSpeechEnd', new Float32Array(16000).fill(0.1)))
  await silence()
  act(() => s.result.current.stop())
  expect(signal?.aborted).toBe(true)
  expect(s.track.stop).toHaveBeenCalledOnce()
  await act(async () => resolve({ ok: true, json: async () => ({ text: 'Дима, бери', stt_ms: 10 }) }))
  expect(s.final).not.toHaveBeenCalled()
})
it('rejects ongoing speech only at the safety bound, not at ten seconds', async () => {
  const s = await setup()
  act(() => event('onSpeechStart'))
  await silence(15000)
  expect(s.onEnd).not.toHaveBeenCalled()
  await silence(45000)
  expect(s.onEnd).toHaveBeenCalledWith('audio-limit')
  expect(s.fetcher).not.toHaveBeenCalled()
  expect(s.result.current.status).toBe('idle')
})

it('releases late microphone permission and can start a fresh session afterward', async () => {
  vi.useFakeTimers()
  const oldTrack = { stop: vi.fn(), readyState: 'live' }
  const newTrack = { stop: vi.fn(), readyState: 'live' }
  const media = (track: typeof oldTrack) => ({ getTracks: () => [track], getAudioTracks: () => [track] })
  let grant!: (value: ReturnType<typeof media>) => void
  const getUserMedia = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          grant = resolve
        }),
    )
    .mockResolvedValue(media(newTrack))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  const { result } = renderHook(() => useVADRecognition(speechDefaults))
  await act(async () => result.current.start(vi.fn()))
  act(() => result.current.stop())
  await act(async () => grant(media(oldTrack)))
  expect(oldTrack.stop).toHaveBeenCalledOnce()
  expect(mic.start).not.toHaveBeenCalled()
  await act(async () => result.current.start(vi.fn()))
  expect(result.current.status).toBe('listening')
  expect(mic.start).toHaveBeenCalledOnce()
})
