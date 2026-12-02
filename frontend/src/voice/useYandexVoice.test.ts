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
beforeEach(() => {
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
function begin(ws: SocketMock, id = 'u1') {
  ws.event({ type: 'input_audio_buffer.speech_started', item_id: id })
  ws.event({ type: 'input_audio_buffer.speech_stopped', item_id: id })
}
const audio = (id: string) => ({ type: 'response.output_audio.delta', response_id: id, delta: 'AAA=' })

it('streams microphone PCM while an application announcement is playing and pauses on VAD', async () => {
  const { result, ws, unmount } = await connected()
  await act(async () => result.current.speech.speak('Новый заказ.', {} as never))
  act(() => {
    ws.event({ type: 'response.created', response: { id: 'a1' } })
    ws.event(audio('a1'))
    WorkletMock.current.port.onmessage?.({ data: new ArrayBuffer(4096) })
  })
  expect(sources).toHaveLength(1)
  expect(ws.sent.at(-1)?.type).toBe('input_audio_buffer.append')
  act(() => begin(ws))
  expect(sources[0].stop).toHaveBeenCalledOnce()
  expect(trackStop).not.toHaveBeenCalled()
  act(() => ws.event(audio('a1')))
  expect(sources).toHaveLength(1)
  unmount()
  expect(trackStop).toHaveBeenCalledOnce()
})

it('ignores a late response.created/audio after stop, including an in-flight announcement', async () => {
  const { result, ws, unmount } = await connected()
  await act(async () => result.current.speech.speak('Устаревший заказ.', {} as never))
  act(() => result.current.speech.stop())
  act(() => {
    ws.event({ type: 'response.created', response: { id: 'late' } })
    ws.event(audio('late'))
  })
  expect(sources).toHaveLength(0)
  unmount()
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

it('queues the committed result until the automatic response has finished', async () => {
  const { result, ws, unmount } = await connected()
  act(() => begin(ws))
  await act(async () => {
    ws.event({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'прими',
    })
    await result.current.speech.speak('Заказ принят.', {} as never)
  })
  expect(ws.sent.some((event) => event.type === 'response.create')).toBe(false)
  act(() => {
    ws.event({ type: 'response.created', response: { id: 'auto' } })
    ws.event({ type: 'response.done', response: { id: 'auto', status: 'completed' } })
  })
  expect(ws.sent.at(-1)?.type).toBe('response.create')
  act(() => {
    ws.event({ type: 'response.created', response: { id: 'confirmation' } })
    ws.event(audio('confirmation'))
  })
  expect(sources).toHaveLength(1)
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

it('logs real_ts from the local speech endpoint to output, ignoring provider buffer offsets', async () => {
  const { result, ws, opts, unmount } = await connected()
  act(() => ws.event({ type: 'session.updated', vad_silence_ms: 700 }))
  // Continuous 46 ms input chunks establish the provider's audio timeline.
  act(() => {
    for (let i = 0; i < 32; i++) {
      vi.advanceTimersByTime(47)
      WorkletMock.current.port.onmessage?.({ data: new ArrayBuffer(4096) })
    }
    local.endpoint = { id: 1, endedAt: performance.now() - 700, valid: true }
    ws.event({ type: 'input_audio_buffer.speech_started', item_id: 'speed1' })
    ws.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'speed1', audio_end_ms: 200 })
  })
  await act(async () =>
    ws.event({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'speed1',
      transcript: 'прими',
    }),
  )
  act(() => {
    ws.event({ type: 'response.created', response: { id: 'auto-speed' } })
    ws.event({ type: 'response.done', response: { id: 'auto-speed', status: 'completed' } })
  })
  await act(async () => result.current.speech.speak('Заказ принят.', {} as never))
  act(() => {
    ws.event({ type: 'response.created', response: { id: 'confirmed-speed' } })
    ws.event({
      type: 'response.output_audio.delta',
      response_id: 'confirmed-speed',
      delta: btoa(String.fromCharCode(0, 16, 0, 16)),
    })
  })
  const measurements = () =>
    opts.onDiagnostic.mock.calls.map((call) => call[1]).filter((d) => typeof d.real_ts === 'number')
  expect(measurements()).toHaveLength(0)
  act(() => vi.advanceTimersByTime(20))
  expect(measurements()).toHaveLength(1)
  expect(measurements()[0].real_ts).toBeGreaterThan(0.7)
  expect(measurements()[0].item_id).toBe('speed1')
  unmount()
})

it.each(['pending command', 'late VAD confirmation', 'replacement segment'])(
  'measures output with %s',
  async (scenario) => {
    let resolveCommand!: (value: YandexCommandResult) => void
    const opts = options()
    opts.onCommand.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCommand = resolve
        }),
    )
    const { result, ws, unmount } = await connected(opts)
    act(() => vi.advanceTimersByTime(1000))
    const endpoint = { id: 1, endedAt: performance.now() - 700, valid: scenario === 'pending command' }
    local.endpoint = endpoint
    act(() => {
      ws.event({ type: 'input_audio_buffer.speech_started', item_id: 'race' })
      if (scenario === 'replacement segment')
        local.endpoint = { id: 2, endedAt: endpoint.endedAt, valid: true }
      ws.event({ type: 'input_audio_buffer.speech_stopped', item_id: 'race' })
      ws.event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'race',
        transcript: 'прими',
      })
    })
    // React can commit the action and ask for speech while the handler's
    // promise is still pending. The turn must already be attached here.
    await act(async () => result.current.speech.speak('Заказ принят.', {} as never))
    if (scenario === 'late VAD confirmation') endpoint.valid = true
    await act(async () => resolveCommand({ ok: true, message: 'Заказ принят.' }))
    act(() => {
      ws.event({ type: 'response.created', response: { id: 'auto-race' } })
      ws.event({ type: 'response.done', response: { id: 'auto-race', status: 'completed' } })
      ws.event({ type: 'response.created', response: { id: 'reply-race' } })
      ws.event({
        type: 'response.output_audio.delta',
        response_id: 'reply-race',
        delta: btoa(String.fromCharCode(0, 16, 0, 16)),
      })
      vi.advanceTimersByTime(20)
    })
    const diagnostics = opts.onDiagnostic.mock.calls.map((call) => call[1])
    expect(diagnostics.filter((d) => d.expects_response === true)).toHaveLength(1)
    expect(diagnostics.filter((d) => typeof d.real_ts === 'number')).toEqual([
      expect.objectContaining({ item_id: 'race', real_ts: expect.any(Number) }),
    ])
    unmount()
  },
)

it('rejects expired offer audio before it can enter the playback queue', async () => {
  const opts = { ...options(), isOfferCurrent: vi.fn(() => true) }
  const { result, ws, unmount } = await connected(opts)
  act(() =>
    result.current.speakOffer('Выгодный заказ.', {
      orderId: 'order1',
      generation: 1,
      revision: 0,
      profitable: true,
    }),
  )
  act(() => ws.event({ type: 'response.created', response: { id: 'expired-offer' } }))
  opts.isOfferCurrent.mockReturnValue(false)
  act(() =>
    ws.event({
      type: 'response.output_audio.delta',
      response_id: 'expired-offer',
      delta: btoa(String.fromCharCode(0, 16)),
    }),
  )
  expect(sources).toHaveLength(0)
  expect(opts.onDiagnostic.mock.calls.some((call) => call[1].stale_offer_started === true)).toBe(false)
  unmount()
})

it('counts one stale profitable offer if it expires between scheduling and output', async () => {
  const opts = { ...options(), isOfferCurrent: vi.fn(() => true) }
  const { result, ws, unmount } = await connected(opts)
  act(() =>
    result.current.speakOffer('Выгодный заказ.', {
      orderId: 'order1',
      generation: 1,
      revision: 0,
      profitable: true,
    }),
  )
  act(() => {
    ws.event({ type: 'response.created', response: { id: 'queued-offer' } })
    for (let i = 0; i < 2; i++)
      ws.event({
        type: 'response.output_audio.delta',
        response_id: 'queued-offer',
        delta: btoa(String.fromCharCode(0, 16)),
      })
  })
  opts.isOfferCurrent.mockReturnValue(false)
  act(() => vi.advanceTimersByTime(100))
  const stale = opts.onDiagnostic.mock.calls.filter((call) => call[1].stale_offer_started === true)
  expect(stale).toHaveLength(1)
  expect(stale[0][1].offer_key).toBe('1:order1')
  unmount()
})

it('keeps the session and microphone alive when cancellation loses a completion race', async () => {
  const { result, ws, unmount } = await connected()
  await act(async () => result.current.speech.speak('Первый заказ.', {} as never))
  act(() => ws.event({ type: 'response.created', response: { id: 'old' } }))
  await act(async () => result.current.speech.speak('Второй заказ.', {} as never))
  const cancel = ws.sent.find((event) => event.type === 'response.cancel')!
  expect(cancel.response_id).toBe('old')
  act(() =>
    ws.event({ type: 'error', error: { code: 'response_cancel_not_active', event_id: cancel.event_id } }),
  )
  expect(result.current.status).toBe('listening')
  expect(result.current.speech.error).toBe('')
  expect(trackStop).not.toHaveBeenCalled()
  expect(ws.sent.at(-1)?.type).toBe('response.create')
  act(() => {
    ws.event({ type: 'response.created', response: { id: 'new' } })
    ws.event({ type: 'error', error: { code: 'response_cancel_not_active', event_id: cancel.event_id } })
    ws.event(audio('new'))
  })
  expect(sources).toHaveLength(1)
  expect(result.current.status).toBe('listening')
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
