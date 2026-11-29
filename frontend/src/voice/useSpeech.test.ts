import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useSpeech } from './useSpeech'
import { speechDefaults } from './speech'
const players: FakeAudio[] = []
class FakeAudio {
  volume = 1
  playbackRate = 1
  preservesPitch = false
  onplaying = null
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  play = vi.fn(async () => {})
  pause = vi.fn()
  constructor(public src: string) {
    players.push(this)
  }
}
afterEach(() => {
  vi.unstubAllGlobals()
  players.length = 0
})
it('never plays a late response after an offer closes and pauses the previous player', async () => {
  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:demo')
      static revokeObjectURL = vi.fn()
    },
  )
  const response = { ok: true, blob: async () => new Blob(['audio']) }
  let resolve!: (value: typeof response) => void
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise<typeof response>((r) => {
          resolve = r
        }),
    ),
  )
  const { result, unmount } = renderHook(() => useSpeech())
  let pending!: Promise<void>
  act(() => {
    pending = result.current.speak('Первый заказ', speechDefaults)
  })
  act(() => result.current.stop())
  await act(async () => {
    resolve(response)
    await pending
  })
  expect(players).toHaveLength(0)
  // The same cached audio is allowed only by an explicit new playback request.
  await act(async () => {
    await result.current.speak('Первый заказ', speechDefaults)
  })
  expect(players).toHaveLength(1)
  await act(async () => {
    await result.current.speak('Первый заказ', speechDefaults)
  })
  expect(players[0].pause).toHaveBeenCalled()
  expect(players).toHaveLength(2)
  act(() => result.current.stop())
  expect(players[1].pause).toHaveBeenCalled()
  unmount()
})

it('signals completion on audio end rather than play, and settles cancellation once', async () => {
  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:demo')
      static revokeObjectURL = vi.fn()
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, blob: async () => new Blob(['audio']) })),
  )
  const { result, unmount } = renderHook(() => useSpeech())
  const done = vi.fn()
  await act(async () => {
    await result.current.speak('Заказ рядом', { ...speechDefaults, rate: 1.75 }, done)
  })
  expect(done).not.toHaveBeenCalled()
  expect(players[0].playbackRate).toBe(1.75)
  expect(result.current.speaking).toBe(true)
  expect(players[0].preservesPitch).toBe(true)
  act(() => result.current.duck(true))
  expect(players[0].volume).toBe(0.2)
  act(() => result.current.duck(false))
  expect(players[0].volume).toBe(1)
  act(() => players[0].onended?.())
  expect(result.current.speaking).toBe(false)
  expect(done).toHaveBeenCalledOnce()
  act(() => result.current.stop())
  expect(done).toHaveBeenCalledOnce()
  const cancelled = vi.fn()
  await act(async () => {
    await result.current.speak('Заказ рядом', speechDefaults, cancelled)
  })
  act(() => result.current.stop())
  expect(cancelled).toHaveBeenCalledOnce()
  unmount()
})

it('finishes browser synthesis on utterance end and reports a failed TTS request without hanging', async () => {
  let utterance!: { onend?: () => void; rate?: number }
  vi.stubGlobal('SpeechSynthesisUtterance', class {})
  const pause = vi.fn(),
    resume = vi.fn()
  vi.stubGlobal('speechSynthesis', {
    cancel: vi.fn(),
    pause,
    resume,
    speak: vi.fn((value: typeof utterance) => {
      utterance = value
    }),
  })
  const { result, unmount } = renderHook(() => useSpeech())
  const done = vi.fn()
  await act(async () => {
    await result.current.speak('Заказ рядом', { ...speechDefaults, provider: 'browser', rate: 1.5 }, done)
  })
  expect(done).not.toHaveBeenCalled()
  expect(utterance.rate).toBe(1.5)
  act(() => result.current.duck(true))
  expect(pause).toHaveBeenCalledOnce()
  act(() => result.current.duck(false))
  expect(resume).toHaveBeenCalled()
  act(() => utterance.onend?.())
  expect(done).toHaveBeenCalledOnce()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Offline')
    }),
  )
  const failed = vi.fn()
  await act(async () => {
    await result.current.speak('Заказ рядом', speechDefaults, failed)
  })
  expect(failed).toHaveBeenCalledOnce()
  expect(result.current.error).toBe('Offline')
  unmount()
})
