import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useSpeech } from './useSpeech'
import { speechDefaults } from './speech'
const players: FakeAudio[] = []
class FakeAudio {
  volume = 1
  playbackRate = 1
  preservesPitch = false
  onplaying: (() => void) | null = null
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
  // An aborted request must be fetched again, even if a transport delivers late.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response),
  )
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

it('sends the selected model and isolates playback and prewarm caches by model', async () => {
  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:demo')
      static revokeObjectURL = vi.fn()
    },
  )
  const fetchAudio = vi.fn(async (_url: string, _options: RequestInit) => ({
    ok: true,
    blob: async () => new Blob(['audio']),
  }))
  vi.stubGlobal('fetch', fetchAudio)
  const { result } = renderHook(() => useSpeech())
  const gemini = { ...speechDefaults, model: 'google/gemini-3.1-flash-tts-preview' as const }
  const grok = { ...speechDefaults, model: 'x-ai/grok-voice-tts-1.0' as const }
  await act(async () => {
    await result.current.prewarm(['Привет'], gemini)
  })
  await act(async () => {
    await result.current.speak('Привет', gemini)
  })
  expect(fetchAudio).toHaveBeenCalledTimes(1)
  await act(async () => {
    await result.current.speak('Привет', grok)
  })
  expect(fetchAudio).toHaveBeenCalledTimes(2)
  expect(JSON.parse(fetchAudio.mock.calls[1][1].body as string)).toEqual({
    text: 'Привет',
    model: grok.model,
  })
})

it('holds a still-loading TTS response and resumes the same player without restarting the text', async () => {
  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:demo')
      static revokeObjectURL = vi.fn()
    },
  )
  let deliver!: (value: unknown) => void
  let signal: AbortSignal | undefined
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, options) => {
      signal = options.signal
      return new Promise((resolve) => {
        deliver = resolve
      })
    }),
  )
  const { result } = renderHook(() => useSpeech())
  let speaking!: Promise<void>
  act(() => {
    speaking = result.current.speak('Заказ рядом', speechDefaults)
  })
  act(() => result.current.pause())
  await act(async () => {
    deliver({ ok: true, blob: async () => new Blob(['audio']) })
    await speaking
  })
  expect(players).toHaveLength(1)
  expect(players[0].play).not.toHaveBeenCalled()
  await act(async () => result.current.resume())
  expect(players[0].play).toHaveBeenCalledOnce()
  act(() => result.current.pause())
  expect(players[0].pause).toHaveBeenCalledOnce()
  await act(async () => result.current.resume())
  expect(players).toHaveLength(1)
  expect(signal?.aborted).toBe(false)
})

it('recognizes its own spoken reply when STT spells out numbers and currency', async () => {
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
  const { result } = renderHook(() => useSpeech())
  await act(async () => result.current.speak('Цена от 300 рублей. Подача до 2 километров.', speechDefaults))
  expect(result.current.isAssistantTranscript('Цена от трёхсот рублей подача до двух километров')).toBe(true)
  expect(result.current.isAssistantTranscript('Дима повысь на пятьдесят рублей')).toBe(false)
})

it('audits legacy TTS at playback, not when audio is requested or buffered', async () => {
  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:audit'
      static revokeObjectURL = () => {}
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, blob: async () => new Blob(['audio']) })),
  )
  const diagnostic = vi.fn()
  const { result, unmount } = renderHook(() => useSpeech(diagnostic))
  await act(async () =>
    result.current.speak('Выгодный заказ. 300 рублей.', speechDefaults, undefined, {
      offer: { orderId: 'audit', generation: 0, revision: 0, profitable: true },
      isCurrent: () => true,
    }),
  )
  expect(diagnostic.mock.calls.filter((c) => c[1].event === 'recommend')).toHaveLength(0)
  act(() => {
    players[0].onplaying?.()
    players[0].onplaying?.()
  })
  expect(diagnostic.mock.calls.filter((c) => c[1].event === 'recommend')).toHaveLength(1)
  expect(diagnostic.mock.calls.find((c) => c[1].event === 'recommend')![1]).toMatchObject({
    event: 'recommend',
    order_id: 'audit',
    order_available: true,
    word_count: 4,
  })
  act(() => players[0].onended?.())
  expect(diagnostic.mock.calls.at(-1)![1].event).toBe('speech_finished')
  unmount()
})

it('rejects unsolicited unprofitable offers before any synthesis or API request', async () => {
  vi.stubGlobal('fetch', vi.fn())
  const done = vi.fn()
  const { result, unmount } = renderHook(() => useSpeech())
  await act(async () =>
    result.current.speak('Заказ рядом.', speechDefaults, done, {
      offer: { orderId: 'nearby', generation: 0, revision: 0, profitable: false },
    }),
  )
  expect(fetch).not.toHaveBeenCalled()
  expect(done).toHaveBeenCalledOnce()
  expect(players).toHaveLength(0)
  unmount()
})
