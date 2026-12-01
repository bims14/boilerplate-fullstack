import { act, renderHook } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { useYandexVoice } from './useYandexVoice'
import type { YandexBinding, YandexCommandResult } from './yandexCommands'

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
