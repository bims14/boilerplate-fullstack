import { act, renderHook } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { useYandexVoice } from './useYandexVoice'
import type { YandexBinding, YandexCommandResult } from './yandexCommands'
import type { SpeechEndpoint } from './localSpeechClock'

const local = vi.hoisted(() => ({
  endpoint: undefined as SpeechEndpoint | undefined,
  destroy: vi.fn(async () => {}),
}))
vi.mock('./localSpeechClock', () => ({
  startLocalSpeechClock: vi.fn(async () => ({ claim: () => local.endpoint, destroy: local.destroy })),
}))

const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = []
const trackStop = vi.fn()
class AudioContextMock {
  static current: AudioContextMock
  constructor() {
    AudioContextMock.current = this
  }
  sampleRate = 44100
  currentTime = 0
  destination = {}
  audioWorklet = { addModule: vi.fn(async () => {}) }
  resume = vi.fn(async () => {})
  close = vi.fn(async () => {})
  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() }
  }
  createGain() {
    return { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }
  }
  createBuffer(_channels: number, length: number, rate: number) {
    return { duration: length / rate, copyToChannel: vi.fn() }
  }
  createBufferSource() {
    const source = {
      start: vi.fn(),
      stop: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      buffer: null,
      onended: null,
    }
    sources.push(source)
    return source
  }
}
class WorkletMock {
  static current: WorkletMock
  port = { onmessage: null as ((event: { data: ArrayBuffer }) => void) | null }
  constructor() {
    WorkletMock.current = this
  }
  connect() {
    return { connect: vi.fn() }
  }
  disconnect() {}
}
class SocketMock {
  static OPEN = 1
  static current: SocketMock
  readyState = 1
  bufferedAmount = 0
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  sent: Record<string, unknown>[] = []
  constructor(public url: URL) {
    SocketMock.current = this
  }
  send(value: string) {
    this.sent.push(JSON.parse(value))
  }
  close = vi.fn()
  event(value: object) {
    this.onmessage?.({ data: JSON.stringify(value) })
  }
}
const binding = {
  mode: 'smart_notification' as const,
  generation: 1,
  activeOffer: true,
  orderId: 'order1',
  orders: [{ id: 'order1', revision: 0, price: 500 }],
}
const options = () => ({
  enabled: true,
  context: '{"orders":[]}',
  getBinding: () => binding,
  onCommand: vi.fn(
    async (_text: string, _binding: YandexBinding, _signal: AbortSignal): Promise<YandexCommandResult> => ({
      ok: true,
      message: 'Заказ принят.',
    }),
  ),
  onDiagnostic: vi.fn(),
})
class UtteranceMock {
  lang = ''
  rate = 1
  voice: SpeechSynthesisVoice | null = null
  onstart?: () => void
  onend?: () => void
  onerror?: () => void
  constructor(public text: string) {}
}
const utterances: UtteranceMock[] = []
const cancelSpeech = vi.fn()
beforeEach(() => {
  utterances.length = 0
  cancelSpeech.mockClear()
  vi.stubGlobal('SpeechSynthesisUtterance', UtteranceMock)
  vi.stubGlobal('speechSynthesis', {
    speak: vi.fn((u: UtteranceMock) => utterances.push(u)),
    cancel: cancelSpeech,
    getVoices: () => [{ lang: 'ru-RU', localService: true, name: 'Local Russian' }],
    pause: vi.fn(),
    resume: vi.fn(),
  })
  local.endpoint = undefined
  local.destroy.mockClear()
  vi.useFakeTimers()
  sources.length = 0
  trackStop.mockClear()
  vi.stubGlobal('AudioContext', AudioContextMock)
  vi.stubGlobal('AudioWorkletNode', WorkletMock)
  vi.stubGlobal('WebSocket', SocketMock)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ ticket: 'single-use' }) })),
  )
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({
        getTracks: () => [{ stop: trackStop }],
        getAudioTracks: () => [{ getSettings: () => ({ echoCancellation: true }) }],
      })),
    },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function connected(opts = options()) {
  const hook = renderHook(() => useYandexVoice(opts))
  await act(async () => {
    await hook.result.current.connect()
  })
  const ws = SocketMock.current
  act(() => ws.event({ type: 'session.updated' }))
  expect(hook.result.current.status).toBe('listening')
  return { ...hook, ws, opts }
}

function begin(ws: SocketMock, id = 'u1') {
  ws.event({ type: 'input_audio_buffer.speech_started', item_id: id })
  ws.event({ type: 'input_audio_buffer.speech_stopped', item_id: id })
}
const audio = (id: string) => ({ type: 'response.output_audio.delta', response_id: id, delta: 'AAA=' })

it('closes the socket and microphone when Yandex is disabled', async () => {
  const opts = options()
  const { result, rerender } = renderHook(({ enabled }) => useYandexVoice({ ...opts, enabled }), {
    initialProps: { enabled: true },
  })
  await act(async () => {
    await result.current.connect()
  })
  const ws = SocketMock.current
  act(() => ws.event({ type: 'session.updated' }))
  expect(result.current.status).toBe('listening')
  rerender({ enabled: false })
  expect(ws.close).toHaveBeenCalledOnce()
  expect(trackStop).toHaveBeenCalledOnce()
  expect(local.destroy).toHaveBeenCalledOnce()
  expect(result.current.status).toBe('idle')
  act(() => ws.event({ type: 'session.updated' }))
  expect(result.current.status).toBe('idle')
})

it('returns to idle and releases audio resources after the socket disconnects', async () => {
  const { result, ws } = await connected()
  act(() => ws.onclose?.())
  expect(result.current.status).toBe('idle')
  expect(ws.close).toHaveBeenCalledOnce()
  expect(trackStop).toHaveBeenCalledOnce()
  expect(result.current.speech.speaking).toBe(false)
})

it('uses only one final transcript, not model tool arguments, to execute a command', async () => {
  const { ws, opts, unmount } = await connected()
  act(() => {
    begin(ws)
    ws.event({ type: 'response.created', response: { id: 'r1' } })
    ws.event(audio('r1')) // invented success before the checked tool result
  })
  expect(sources).toHaveLength(0)
  await act(async () => {
    ws.event({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'прими',
    })
    ws.event({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'прими',
    })
  })
  await act(async () =>
    ws.event({
      type: 'response.output_item.done',
      response_id: 'r1',
      item: {
        type: 'function_call',
        name: 'execute_command',
        call_id: 'c1',
        arguments: '{"orderId":"another","price":1}',
      },
    }),
  )
  expect(opts.onCommand).toHaveBeenCalledOnce()
  expect(opts.onCommand.mock.calls[0]).toEqual(['прими', binding, expect.any(AbortSignal)])
  const tool = ws.sent.find((event) => event.type === 'app.tool_result')
  expect(JSON.parse(String(tool?.output))).toMatchObject({ ok: true, silent: true })
  expect(sources).toHaveLength(0)
  unmount()
})

it('rejects late transcripts from previous turns and aborts their command requests', async () => {
  const { ws, opts, unmount } = await connected()
  await act(async () => {
    begin(ws, 'u1')
    ws.event({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'прими',
    })
  })
  const signal = opts.onCommand.mock.calls[0][2] as AbortSignal
  act(() => {
    begin(ws, 'u2')
    ws.event({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'пропусти',
    })
  })
  expect(signal.aborted).toBe(true)
  expect(opts.onCommand).toHaveBeenCalledOnce()
  unmount()
})

it('reports missing credentials before requesting microphone access', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, json: async () => ({ error: 'Настройте YANDEX_CLOUD_API_KEY' }) })),
  )
  const { result, unmount } = renderHook(() => useYandexVoice(options()))
  await act(async () => result.current.connect())
  expect(result.current.status).toBe('idle')
  expect(result.current.speech.error).toContain('YANDEX_CLOUD_API_KEY')
  expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
  unmount()
})

it('ignores uncorrelated cancellation errors but still closes on invalid credentials', async () => {
  const { result, ws, unmount } = await connected()
  act(() => ws.event({ type: 'error', error: { code: 'response_cancel_not_active' } }))
  expect(result.current.status).toBe('listening')
  expect(trackStop).not.toHaveBeenCalled()
  act(() => ws.event({ type: 'error', error: { code: 'invalid_credentials', message: 'Неверный ключ' } }))
  expect(result.current.status).toBe('idle')
  expect(result.current.speech.error).toBe('Неверный ключ')
  expect(trackStop).toHaveBeenCalledOnce()
  unmount()
})

it('separates active user speech from the STT processing interval for the header', async () => {
  const { result, ws, unmount } = await connected()
  expect(result.current.inputSpeaking).toBe(false)
  act(() => ws.event({ type: 'input_audio_buffer.speech_started', item_id: 'header-state' }))
  expect(result.current.inputSpeaking).toBe(true)
  act(() => ws.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'header-state' }))
  expect(result.current.inputSpeaking).toBe(false)
  expect(result.current.processing).toBe(true)
  await act(async () =>
    ws.event({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'header-state',
      transcript: 'прими',
    }),
  )
  expect(result.current.processing).toBe(false)
  unmount()
})

it('reconnects after an unexpected disconnect with a fresh ticket', async () => {
  const { result, ws, unmount } = await connected()
  act(() => ws.onclose?.())
  expect(result.current.speech.error).not.toBe('')
  await act(async () => result.current.connect())
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(SocketMock.current).not.toBe(ws)
  act(() => SocketMock.current.event({ type: 'session.updated' }))
  expect(result.current.status).toBe('listening')
  expect(result.current.speech.error).toBe('')
  unmount()
})

it('keeps the session alive after VAD noise produces no transcript', async () => {
  const { result, ws, opts, unmount } = await connected()
  act(() => {
    begin(ws)
    vi.advanceTimersByTime(15001)
  })
  expect(result.current.status).toBe('listening')
  expect(result.current.processing).toBe(false)
  expect(trackStop).not.toHaveBeenCalled()
  expect(opts.onCommand).not.toHaveBeenCalled()
  act(() => WorkletMock.current.port.onmessage?.({ data: new ArrayBuffer(4096) }))
  expect(ws.sent.at(-1)?.type).toBe('input_audio_buffer.append')
  await act(async () => {
    begin(ws, 'u2')
    ws.event({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u2',
      transcript: 'прими',
    })
  })
  expect(opts.onCommand).toHaveBeenCalledOnce()
  unmount()
})

const requests = (ws: SocketMock) => ws.sent.filter((e) => e.type === 'app.announcement')
function agentAudio(ws: SocketMock, id = requests(ws).at(-1)?.event_id as string) {
  ws.event({
    type: 'response.created',
    response: { id, metadata: { app_announcement: true, request_id: id } },
  })
  ws.event({
    type: 'response.output_audio.delta',
    response_id: id,
    delta: btoa(String.fromCharCode(0, 16, 0, 16)),
  })
  vi.advanceTimersByTime(20)
}
function agentDone(ws: SocketMock, id = requests(ws).at(-1)?.event_id as string, status = 'completed') {
  ws.event({ type: 'response.done', response: { id, status } })
  AudioContextMock.current.currentTime = 3
  vi.advanceTimersByTime(100)
}

it('uses the service agent for speech while microphone PCM keeps streaming', async () => {
  const { result, ws, unmount } = await connected()
  await act(async () => result.current.speech.speak('Заказ #123 принят.', {} as never))
  expect(requests(ws)).toHaveLength(1)
  expect(requests(ws)[0].text).toBe('Заказ принят.')
  expect(utterances).toHaveLength(0)
  expect(result.current.speech.preparing).toBe(1)
  act(() => {
    agentAudio(ws)
    WorkletMock.current.port.onmessage?.({ data: new ArrayBuffer(4096) })
  })
  expect(result.current.speech.speaking).toBe(true)
  expect(sources).toHaveLength(1)
  expect(ws.sent.at(-1)?.type).toBe('input_audio_buffer.append')
  act(() => begin(ws))
  expect(sources[0].stop).toHaveBeenCalled()
  expect(ws.sent.some((e) => e.type === 'app.tts.cancel')).toBe(true)
  expect(trackStop).not.toHaveBeenCalled()
  unmount()
})

it('rejects late audio after replacement and stop, and ignores autonomous agent responses', async () => {
  const { result, ws, unmount } = await connected()
  await act(async () => result.current.speech.speak('Первый ответ.', {} as never))
  const first = requests(ws)[0].event_id as string
  await act(async () => result.current.speech.speak('Второй ответ.', {} as never))
  act(() => {
    agentAudio(ws, first)
    ws.event({ type: 'response.created', response: { id: 'autonomous' } })
    ws.event(audio('autonomous'))
  })
  expect(sources).toHaveLength(0)
  act(() => {
    result.current.speech.stop()
    agentAudio(ws)
  })
  expect(sources).toHaveLength(0)
  unmount()
})

it('completes only after the actual audio is drained, and mutes completion notices', async () => {
  const { result, ws, unmount } = await connected()
  const muted = vi.fn(),
    done = vi.fn()
  await act(async () => result.current.speech.speak('Заказ #123 завершён.', {} as never, muted))
  expect(requests(ws)).toHaveLength(0)
  expect(muted).toHaveBeenCalledOnce()
  await act(async () => result.current.speech.speak('Заказ принят.', {} as never, done))
  act(() => agentAudio(ws))
  expect(done).not.toHaveBeenCalled()
  act(() => agentDone(ws))
  expect(done).toHaveBeenCalledOnce()
  expect(result.current.speech.speaking).toBe(false)
  unmount()
})

it('blocks unprofitable offers through both entry points and deduplicates profitable ones', async () => {
  const { result, ws, unmount } = await connected()
  const offer = { orderId: 'nearby', generation: 1, revision: 0, profitable: false }
  act(() => result.current.speakOffer('Заказ рядом.', offer))
  await act(async () => result.current.speech.speak('Заказ рядом.', {} as never, undefined, { offer }))
  expect(requests(ws)).toHaveLength(0)
  act(() => {
    result.current.speakOffer('Выгодный заказ.', { ...offer, profitable: true })
    result.current.speakOffer('Выгодный заказ.', { ...offer, profitable: true })
  })
  expect(requests(ws)).toHaveLength(1)
  unmount()
})

it('checks current availability before queueing and before audible output', async () => {
  let current = true
  const opts = { ...options(), isOfferCurrent: () => current }
  const { result, ws, unmount } = await connected(opts)
  act(() =>
    result.current.speakOffer('Выгодный заказ.', {
      orderId: 'good',
      generation: 1,
      revision: 0,
      profitable: true,
    }),
  )
  current = false
  act(() => agentAudio(ws))
  expect(sources).toHaveLength(0)
  expect(opts.onDiagnostic.mock.calls.some((c) => c[1].event === 'recommend')).toBe(false)
  unmount()
})

it.each(['pending command', 'late VAD confirmation', 'replacement segment'])(
  'measures real_ts from local speech end to scheduled agent output with %s',
  async (scenario) => {
    let resolve!: (value: YandexCommandResult) => void
    const opts = options()
    opts.onCommand.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r
        }),
    )
    const { result, ws, unmount } = await connected(opts)
    act(() => vi.advanceTimersByTime(1000))
    const endpoint = { id: 1, endedAt: performance.now() - 700, valid: scenario === 'pending command' }
    local.endpoint = endpoint
    act(() => {
      ws.event({ type: 'input_audio_buffer.speech_started', item_id: 'speed' })
      if (scenario === 'replacement segment') local.endpoint = { ...endpoint, id: 2, valid: true }
      ws.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'speed', audio_end_ms: 999999 })
      ws.event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'speed',
        transcript: 'прими',
      })
    })
    await act(async () => result.current.speech.speak('Заказ принят.', {} as never))
    if (scenario === 'late VAD confirmation') endpoint.valid = true
    act(() => {
      vi.advanceTimersByTime(100)
      agentAudio(ws)
    })
    const measurements = opts.onDiagnostic.mock.calls
      .map((c) => c[1])
      .filter((d) => typeof d.real_ts === 'number')
    expect(measurements).toHaveLength(1)
    expect(measurements[0]).toMatchObject({
      item_id: 'speed',
      tts_provider: 'yandex_agent',
      playback_start_source: 'web_audio_output',
    })
    expect(measurements[0].real_ts).toBeGreaterThanOrEqual(0.8)
    await act(async () => resolve({ ok: true, message: 'Заказ принят.' }))
    unmount()
  },
)

it('never replays echo and only recovers unknown speech once', async () => {
  const opts = options()
  opts.onCommand.mockResolvedValue({ ok: false, message: 'Не понял' })
  const { result, ws, unmount } = await connected(opts)
  act(() => {
    result.current.speakOffer('Выгодный заказ.', {
      orderId: 'good',
      generation: 1,
      revision: 0,
      profitable: true,
    })
    agentAudio(ws)
    begin(ws)
  })
  await act(async () =>
    ws.event({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'Выгодный заказ.',
    }),
  )
  expect(opts.onCommand).not.toHaveBeenCalled()
  expect(requests(ws)).toHaveLength(1)
  unmount()
})

it('logs the actual agent transcript and leaves microphone alive after output failure', async () => {
  const { result, ws, opts, unmount } = await connected()
  await act(async () => result.current.speech.speak('Ответ.', {} as never))
  const id = requests(ws)[0].event_id
  act(() => {
    ws.event({ type: 'response.output_audio_transcript.done', response_id: id, transcript: 'Текст агента.' })
    agentDone(ws, id as string, 'failed')
  })
  expect(
    opts.onDiagnostic.mock.calls.some(
      (c) => c[1].generated_text === 'Текст агента.' && c[1].text_source === 'provider_transcript',
    ),
  ).toBe(true)
  expect(result.current.status).toBe('listening')
  expect(trackStop).not.toHaveBeenCalled()
  expect(requests(ws)).toHaveLength(1)
  unmount()
})
