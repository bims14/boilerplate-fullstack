import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMicVAD } from '@ricky0123/vad-react'
import { encodeVoiceWAV, voiceAudioStats } from './audio'
import type { RecognitionInput, RecognitionOptions } from './useRecognition'
import type { SpeechSettings } from './speech'

const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
export const FAST_ENDPOINT_MS = 700
export const CONVERSATION_ENDPOINT_MS = 1400
export const FEED_PRE_ROLL_MS = 1000
export const MAX_FEED_SPEECH_MS = 60000
interface Session {
  final: (text: string) => void
  options?: RecognitionOptions
  abort: AbortController
}
// VAD captures continuously, including while earlier segments await STT. The
// bounded FIFO preserves a command spoken immediately after the wake word.
export function useVADRecognition(
  settings: SpeechSettings,
  onDiagnostic?: (details: Record<string, unknown>) => void,
): RecognitionInput {
  const [status, setStatus] = useState<RecognitionInput['status']>('idle')
  const [error, setError] = useState(''),
    [interim, setInterim] = useState('')
  const latest = useRef({ settings, onDiagnostic })
  useLayoutEffect(() => {
    latest.current = { settings, onDiagnostic }
  })
  const session = useRef<Session | null>(null),
    stream = useRef<MediaStream | null>(null)
  const chunks = useRef<Float32Array[]>([]),
    queue = useRef<Float32Array[]>([])
  const processing = useRef<Session | null>(null),
    speaking = useRef(false)
  const segmentStart = useRef(0),
    lastEnd = useRef(0)
  const endpoint = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const maximum = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const vadRef = useRef<ReturnType<typeof useMicVAD> | null>(null)
  const controls = useRef(Promise.resolve())
  const mounted = useRef(true)
  const valid = (s: Session) => mounted.current && session.current === s && !s.abort.signal.aborted
  function stop() {
    const s = session.current
    session.current = null
    s?.abort.abort()
    clearTimeout(endpoint.current)
    clearTimeout(maximum.current)
    chunks.current.forEach((audio) => audio.fill(0))
    queue.current.forEach((audio) => audio.fill(0))
    chunks.current = []
    queue.current = []
    speaking.current = false
    lastEnd.current = 0
    maximum.current = undefined
    stream.current?.getTracks().forEach((track) => track.stop())
    stream.current = null
    controls.current = controls.current
      .then(async () => {
        await vadRef.current?.pause()
      })
      .catch(() => {})
    if (mounted.current) {
      setStatus('idle')
      setInterim('')
    }
  }
  function fail(s: Session, message: string, reason: string) {
    if (!valid(s)) return
    setError(message)
    stop()
    s.options?.onEnd(reason)
  }
  async function openStream() {
    const s = session.current
    if (!s) throw new Error('Микрофон выключен')
    if (stream.current?.getAudioTracks().every((track) => track.readyState === 'live')) return stream.current
    const media = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    if (!valid(s)) {
      media.getTracks().forEach((track) => track.stop())
      throw new Error('Сессия завершена')
    }
    stream.current = media
    return media
  }
  async function drain(s: Session) {
    if (processing.current === s || !valid(s)) return
    processing.current = s
    try {
      while (queue.current.length && valid(s)) {
        const samples = queue.current.shift()!
        try {
          const stats = voiceAudioStats(samples)
          const model = latest.current.settings.sttModel
          setInterim('Распознаю фразу…')
          const form = new FormData()
          form.append('file', encodeVoiceWAV(samples), 'command.wav')
          form.append('model', model)
          samples.fill(0)
          const start = performance.now()
          const response = await fetch(base + '/api/v1/simulation/transcriptions', {
            method: 'POST',
            body: form,
            signal: AbortSignal.any([s.abort.signal, AbortSignal.timeout(18000)]),
          })
          if (!response.ok) throw new Error('Распознавание RouterAI недоступно. Повторно включите микрофон.')
          const result = (await response.json()) as { text: string; stt_ms: number; model?: string }
          if (!valid(s)) return
          latest.current.onDiagnostic?.({
            source: 'feed-vad',
            ...stats,
            stt_model: result.model ?? model,
            stt_model_confirmed: Boolean(result.model),
            stt_language_hint: 'ru',
            stt_ms: result.stt_ms,
            stt_roundtrip_ms: Math.round(performance.now() - start),
          })
          setInterim('')
          if (result.text.trim()) s.final(result.text.trim())
          else s.options?.onMisfire?.()
          if (!valid(s)) return
          // The wake transcript can arrive after the following command has
          // already started/ended. Preserve that activity across STT latency.
          if (speaking.current || chunks.current.length) s.options?.onSpeechStart?.()
          else if (queue.current.length) s.options?.onSpeechEnd?.()
          if (!s.options?.continuous) {
            stop()
            s.options?.onEnd('end')
            return
          }
        } finally {
          samples.fill(0)
        }
      }
    } catch (cause) {
      if (valid(s)) fail(s, cause instanceof Error ? cause.message : 'Ошибка распознавания', 'network')
    } finally {
      if (processing.current === s) processing.current = null
    }
  }
  function submitSegment(s: Session) {
    if (!valid(s) || !chunks.current.length) return
    clearTimeout(maximum.current)
    maximum.current = undefined
    const length = chunks.current.reduce((n, chunk) => n + chunk.length, 0)
    if (length > 62 * 16000 || queue.current.length >= 4) {
      fail(s, 'Слишком длинная речь или очередь команд. Повторно включите микрофон.', 'audio-limit')
      return
    }
    const audio = new Float32Array(length)
    let offset = 0
    for (const chunk of chunks.current) {
      audio.set(chunk, offset)
      offset += chunk.length
      chunk.fill(0)
    }
    chunks.current = []
    lastEnd.current = 0
    s.options?.onSpeechEnd?.()
    queue.current.push(audio)
    void drain(s)
  }
  const vad = useMicVAD({
    model: 'v5',
    startOnLoad: false,
    baseAssetPath: '/vad/',
    onnxWASMBasePath: '/vad/',
    ortConfig: (ort) => {
      ort.env.wasm.numThreads = 1
    },
    positiveSpeechThreshold: 0.8,
    negativeSpeechThreshold: 0.45,
    redemptionMs: FAST_ENDPOINT_MS,
    preSpeechPadMs: FEED_PRE_ROLL_MS,
    minSpeechMs: 250,
    submitUserSpeechOnPause: false,
    getStream: openStream,
    pauseStream: async () => {},
    resumeStream: async (media) =>
      media.getAudioTracks().every((track) => track.readyState === 'live') ? media : openStream(),
    onSpeechStart: () => {
      const s = session.current
      if (!s || !valid(s)) return
      clearTimeout(endpoint.current)
      speaking.current = true
      segmentStart.current = Date.now()
      s.options?.onSpeechStart?.()
      if (!maximum.current)
        maximum.current = setTimeout(() => {
          if (valid(s)) fail(s, 'Речь дольше 60 секунд: команда отменена.', 'audio-limit')
        }, MAX_FEED_SPEECH_MS)
    },
    onSpeechEnd: (samples) => {
      const s = session.current
      if (!s || !valid(s)) {
        samples.fill(0)
        return
      }
      speaking.current = false
      const overlapMs = lastEnd.current
        ? Math.max(0, FEED_PRE_ROLL_MS - (segmentStart.current - lastEnd.current))
        : 0
      chunks.current.push(samples.slice(Math.min(samples.length, Math.round(overlapMs * 16))))
      samples.fill(0)
      lastEnd.current = Date.now()
      const silence = s.options?.endpointMode?.() === 'fast' ? FAST_ENDPOINT_MS : CONVERSATION_ENDPOINT_MS
      latest.current.onDiagnostic?.({
        source: 'feed-vad',
        endpoint_silence_ms: silence,
        pre_roll_ms: FEED_PRE_ROLL_MS,
      })
      endpoint.current = setTimeout(() => submitSegment(s), silence - FAST_ENDPOINT_MS)
    },
    onVADMisfire: () => {
      const s = session.current
      if (!s || !valid(s)) return
      speaking.current = false
      if (chunks.current.length) {
        endpoint.current = setTimeout(() => submitSegment(s), 0)
        return
      }
      clearTimeout(maximum.current)
      maximum.current = undefined
      s.options?.onMisfire?.()
    },
  })
  useLayoutEffect(() => {
    vadRef.current = vad
  })
  function launch(s: Session) {
    if (vadRef.current?.loading) return
    if (vadRef.current?.errored) {
      fail(s, 'Не удалось загрузить локальный VAD.', 'vad-error')
      return
    }
    controls.current = controls.current
      .then(async () => {
        if (!valid(s)) return
        await openStream()
        if (!valid(s)) return
        await vadRef.current?.start()
        if (valid(s)) setStatus('listening')
      })
      .catch((cause: unknown) =>
        fail(s, cause instanceof Error ? cause.message : 'Микрофон недоступен', 'audio-capture'),
      )
  }
  useEffect(() => {
    if (session.current && !vad.loading) launch(session.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vad.loading, vad.errored])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      stop()
    }
  }, [])
  function start(final: (text: string) => void, options?: RecognitionOptions) {
    if (session.current) return
    const s = { final, options, abort: new AbortController() }
    session.current = s
    setStatus('requesting')
    setError('')
    setInterim('')
    launch(s)
  }
  return {
    supported: Boolean(navigator.mediaDevices?.getUserMedia),
    status,
    error,
    interim,
    endpointed: true,
    start,
    stop,
  }
}
