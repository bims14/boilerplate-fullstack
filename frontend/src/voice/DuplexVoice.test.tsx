import { act, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DuplexVoice, type DuplexVoiceProps } from './DuplexVoice'
import { speechDefaults } from './speech'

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
})
function setup(action = 'UNKNOWN', delayed = false, extra: Partial<DuplexVoiceProps> = {}) {
  let resolveSTT!: (value: unknown) => void
  let valid = true
  const fetcher = vi.fn(async (url: string, options: RequestInit) => {
    if (options.method === 'DELETE') return { ok: true }
    if (url.endsWith('/voice/offers')) return { ok: true, json: async () => ({ token: 'secret' }) }
    if (url.endsWith('/transcriptions')) {
      if (delayed)
        return await new Promise((resolve) => {
          resolveSTT = resolve
        })
      return { ok: true, json: async () => ({ text: 'Дима, бери', stt_ms: 100 }) }
    }
    return {
      ok: true,
      json: async () => ({
        action,
        order_id: 'order-1',
        generation: 0,
        revision: 0,
        command_id: 'command-1',
      }),
    }
  })
  vi.stubGlobal('fetch', fetcher)
  const speech = {
    speak: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(async () => {}),
    stop: vi.fn(),
    speaking: true,
  }
  const props = {
    orderId: 'order-1',
    generation: 0,
    revision: 0,
    price: 250,
    narration: 'Заказ рядом. 250 рублей.',
    settings: speechDefaults,
    speech,
    isCurrent: () => valid,
    onDecision: vi.fn(() => true),
    onPhase: vi.fn(),
    onClose: vi.fn(),
    onDiagnostic: vi.fn(),
    ...extra,
  } as unknown as DuplexVoiceProps
  const view = render(<DuplexVoice {...props} />)
  return {
    ...view,
    props,
    speech,
    fetcher,
    invalidate: () => {
      valid = false
    },
    resolveSTT: () => resolveSTT({ ok: true, json: async () => ({ text: 'Дима, бери', stt_ms: 100 }) }),
  }
}
const event = (name: string, ...args: unknown[]) =>
  (mic.options[name] as (...args: unknown[]) => void)(...args)
it('starts mic before TTS, immediately pauses on VAD and resumes ambiguous speech without executing it', async () => {
  const s = setup()
  await waitFor(() => expect(s.speech.speak).toHaveBeenCalledOnce())
  expect(mic.start.mock.invocationCallOrder[0]).toBeLessThan(s.speech.speak.mock.invocationCallOrder[0])
  expect(mic.options).toMatchObject({
    preSpeechPadMs: 1000,
    minSpeechMs: 160,
    submitUserSpeechOnPause: false,
    baseAssetPath: '/vad/',
  })
  act(() => event('onSpeechStart'))
  expect(s.speech.pause).toHaveBeenCalledOnce()
  expect(mic.pause).not.toHaveBeenCalled()
  const samples = new Float32Array(16000).fill(0.1)
  await act(async () => event('onSpeechEnd', samples))
  await waitFor(() => expect(s.speech.resume).toHaveBeenCalledOnce())
  expect(s.props.onDecision).not.toHaveBeenCalled()
  expect(samples.every((sample) => sample === 0)).toBe(true)
  const stt = s.fetcher.mock.calls.find(([url]) => url.endsWith('/transcriptions'))!
  const form = stt[1].body as FormData
  expect(form.get('model')).toBe('openai/whisper-large-v3-turbo')
  expect((form.get('file') as File).type).toBe('audio/wav')
})
it('cancels output before applying a valid bound command and never resumes it', async () => {
  const s = setup('ACCEPT')
  await waitFor(() => expect(s.speech.speak).toHaveBeenCalledOnce())
  act(() => event('onSpeechStart'))
  await act(async () => event('onSpeechEnd', new Float32Array(16000).fill(0.1)))
  await waitFor(() => expect(s.props.onDecision).toHaveBeenCalledOnce())
  expect(s.speech.stop.mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(s.props.onDecision).mock.invocationCallOrder[0],
  )
  expect(s.speech.resume).not.toHaveBeenCalled()
  act(() => event('onSpeechStart'))
  await act(async () => event('onSpeechEnd', new Float32Array(16000)))
  expect(s.props.onDecision).toHaveBeenCalledOnce()
})
it('ignores a late STT result after the order becomes stale', async () => {
  const s = setup('ACCEPT', true)
  await waitFor(() => expect(s.speech.speak).toHaveBeenCalledOnce())
  act(() => event('onSpeechStart'))
  await act(async () => event('onSpeechEnd', new Float32Array(16000).fill(0.1)))
  s.invalidate()
  await act(async () => s.resolveSTT())
  expect(s.props.onDecision).not.toHaveBeenCalled()
  expect(s.speech.resume).not.toHaveBeenCalled()
  expect(s.fetcher.mock.calls.some(([url]) => url.endsWith('/voice/commands'))).toBe(false)
})
it('aborts transcription, stops microphone tracks and revokes the lease on unmount', async () => {
  const track = { stop: vi.fn(), getSettings: () => ({ echoCancellation: true }) }
  const media = { getTracks: () => [track], getAudioTracks: () => [track] }
  const getUserMedia = vi.fn(async () => media)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  const s = setup('ACCEPT', true)
  await waitFor(() => expect(s.speech.speak).toHaveBeenCalledOnce())
  await act(async () => {
    await (mic.options.getStream as () => Promise<unknown>)()
  })
  expect(getUserMedia).toHaveBeenCalledWith({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
  act(() => event('onSpeechStart'))
  await act(async () => event('onSpeechEnd', new Float32Array(16000).fill(0.1)))
  const signal = s.fetcher.mock.calls.find(([url]) => url.endsWith('/transcriptions'))![1].signal!
  s.unmount()
  expect(signal.aborted).toBe(true)
  expect(track.stop).toHaveBeenCalledOnce()
  await act(async () => s.resolveSTT())
  expect(s.props.onDecision).not.toHaveBeenCalled()
  expect(s.fetcher.mock.calls.at(-1)?.[1].method).toBe('DELETE')
})
it.each(['STOP', 'REPEAT'])('handles %s without mutating the order', async (action) => {
  const s = setup(action)
  await waitFor(() => expect(s.speech.speak).toHaveBeenCalledOnce())
  act(() => event('onSpeechStart'))
  await act(async () => event('onSpeechEnd', new Float32Array(16000).fill(0.1)))
  await waitFor(() => expect(s.speech.stop).toHaveBeenCalledOnce())
  expect(s.props.onDecision).not.toHaveBeenCalled()
  expect(s.speech.speak).toHaveBeenCalledTimes(action === 'REPEAT' ? 2 : 1)
})

it('keeps a silent nearby offer listening and waits beyond 44 seconds for an explicit decision', async () => {
  vi.useFakeTimers()
  try {
    const s = setup('UNKNOWN', false, { silent: true, waitForDecision: true })
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(s.speech.speak).not.toHaveBeenCalled()
    expect(s.props.onPhase).toHaveBeenCalledWith('listening')
    await act(async () => vi.advanceTimersByTimeAsync(60000))
    expect(s.props.onClose).not.toHaveBeenCalled()
    s.unmount()
  } finally {
    vi.useRealTimers()
  }
})
