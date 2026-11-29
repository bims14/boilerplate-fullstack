import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useRecognition, type Recognition } from './useRecognition'
const instances: Recognition[] = []
const latest = () => instances[instances.length - 1]
class FakeRecognition implements Recognition {
  lang = ''
  continuous = false
  interimResults = false
  maxAlternatives = 1
  onstart: Recognition['onstart'] = null
  onend: Recognition['onend'] = null
  onerror: Recognition['onerror'] = null
  onresult: Recognition['onresult'] = null
  constructor() {
    instances.push(this)
  }
  start = vi.fn(() => this.onstart?.())
  stop = vi.fn(() => this.onend?.())
  abort = vi.fn()
}
afterEach(() => vi.unstubAllGlobals())
it('starts only on click, applies final transcript once, ignores interim text and aborts on unmount', () => {
  vi.stubGlobal('SpeechRecognition', FakeRecognition)
  const callback = vi.fn(),
    { result, unmount } = renderHook(() => useRecognition())
  expect(result.current.status).toBe('idle')
  act(() => result.current.start(callback))
  expect(latest().start).toHaveBeenCalledOnce()
  expect(latest().lang).toBe('ru-RU')
  act(() =>
    latest().onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'ставь' } }] }),
  )
  expect(callback).not.toHaveBeenCalled()
  act(() =>
    latest().onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: 'Ставь четыреста' } }],
    }),
  )
  expect(callback).toHaveBeenCalledWith('Ставь четыреста')
  expect(latest().stop).toHaveBeenCalledOnce()
  act(() => result.current.start(callback))
  unmount()
  expect(latest().abort).toHaveBeenCalled()
})
it('reports denied microphone access and prevents late results from acting', () => {
  vi.stubGlobal('SpeechRecognition', FakeRecognition)
  const callback = vi.fn(),
    { result } = renderHook(() => useRecognition())
  act(() => result.current.start(callback))
  act(() => latest().onerror?.({ error: 'not-allowed' }))
  expect(result.current.error).toContain('запрещён')
  expect(result.current.status).toBe('idle')
  expect(latest().onresult).toBeNull()
  expect(callback).not.toHaveBeenCalled()
})
it('uses an echo-cancelled microphone track and releases it on stop', async () => {
  vi.stubGlobal('SpeechRecognition', FakeRecognition)
  const track = { kind: 'audio', readyState: 'live', stop: vi.fn() }
  const getUserMedia = vi.fn(async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  const { result } = renderHook(() => useRecognition())
  const interim = vi.fn()
  await act(async () =>
    result.current.start(vi.fn(), { onEnd: vi.fn(), onInterim: interim, processedInput: true }),
  )
  expect(getUserMedia).toHaveBeenCalledWith({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
  expect(latest().start).toHaveBeenCalledWith(track)
  act(() => latest().onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'бери' } }] }))
  expect(interim).toHaveBeenCalledWith('бери')
  act(() => result.current.stop())
  expect(track.stop).toHaveBeenCalledOnce()
})
it('releases a late microphone permission result after the notification closes', async () => {
  vi.stubGlobal('SpeechRecognition', FakeRecognition)
  const track = { stop: vi.fn() }
  const media = { getTracks: () => [track], getAudioTracks: () => [track] }
  let grant!: (value: typeof media) => void
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: vi.fn(
        () =>
          new Promise<typeof media>((resolve) => {
            grant = resolve
          }),
      ),
    },
  })
  const { result } = renderHook(() => useRecognition())
  act(() => result.current.start(vi.fn(), { onEnd: vi.fn(), processedInput: true }))
  act(() => result.current.stop())
  await act(async () => grant(media))
  expect(track.stop).toHaveBeenCalledOnce()
  expect(latest().start).not.toHaveBeenCalled()
})
it('keeps one continuous recognition session across final fragments and ignores repeated final results', () => {
  vi.stubGlobal('SpeechRecognition', FakeRecognition)
  const callback = vi.fn()
  const { result, unmount } = renderHook(() => useRecognition())
  act(() => result.current.start(callback, { onEnd: vi.fn(), continuous: true }))
  const r = latest()
  expect(r.continuous).toBe(true)
  const first = { isFinal: true, 0: { transcript: 'Эдик Повысь' } }
  const second = { isFinal: true, 0: { transcript: 'на 50 рублей первый заказ' } }
  act(() => r.onresult?.({ resultIndex: 0, results: [first] }))
  act(() => r.onresult?.({ resultIndex: 0, results: [first, second] }))
  expect(callback.mock.calls.map((call) => call[0])).toEqual(['Эдик Повысь', 'на 50 рублей первый заказ'])
  expect(r.start).toHaveBeenCalledOnce()
  expect(r.stop).not.toHaveBeenCalled()
  unmount()
  expect(r.abort).toHaveBeenCalledOnce()
})
