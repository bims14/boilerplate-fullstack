import { useEffect, useLayoutEffect, useRef } from 'react'
import { useMicVAD } from '@ricky0123/vad-react'
import { encodeVoiceWAV, voiceAudioStats } from './audio'
import type { SpeechSettings } from './speech'
import type { useSpeech } from './useSpeech'
import type { SpeechPlaybackOptions } from './voiceDelivery'

const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
export type DuplexPhase = 'idle' | 'preparing' | 'simultaneous' | 'listening' | 'transcribing'
export interface VoiceDecision {
  action: 'ACCEPT' | 'SKIP' | 'INCREASE' | 'STOP' | 'REPEAT' | 'UNKNOWN'
  price?: number
  order_id: string
  generation: number
  revision: number
  command_id: string
}
export interface DuplexVoiceProps {
  orderId: string
  generation: number
  revision: number
  price: number
  narration: string
  playback?: SpeechPlaybackOptions
  silent?: boolean
  waitForDecision?: boolean
  settings: SpeechSettings
  speech: ReturnType<typeof useSpeech>
  isCurrent: () => boolean
  onDecision: (decision: VoiceDecision, text: string) => boolean
  onPhase: (phase: DuplexPhase) => void
  onClose: () => void
  onDiagnostic: (text: string, details: Record<string, unknown>) => void
}

// Mounted for one offer/revision only. Input owns its MediaStream; output owns
// its HTMLAudioElement. No playback or STT state ever disables the microphone.
export function DuplexVoice(props: DuplexVoiceProps) {
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
  })
  const live = useRef(false),
    stream = useRef<MediaStream | null>(null)
  const token = useRef(''),
    processing = useRef(false),
    resetting = useRef(false)
  const finished = useRef(false),
    utterance = useRef(false)
  const request = useRef<AbortController | null>(null)
  const speechTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const vadRef = useRef<{ start: () => Promise<void>; pause: () => Promise<void> } | null>(null)
  const resetQueue = useRef(Promise.resolve())
  const valid = () => live.current && !finished.current && !document.hidden && latest.current.isCurrent()
  const log = (text: string, details: Record<string, unknown> = {}) => {
    if (live.current) latest.current.onDiagnostic(text, { orderId: props.orderId, ...details })
  }
  const phase = (value: DuplexPhase) => {
    if (live.current) latest.current.onPhase(value)
  }
  const announce = () => {
    if (!valid()) return
    phase('simultaneous')
    if (latest.current.silent) {
      phase('listening')
      return
    }
    void latest.current.speech.speak(
      latest.current.narration,
      latest.current.settings,
      () => {
        if (valid() && !processing.current && !utterance.current) phase('listening')
      },
      latest.current.playback,
    )
    if (utterance.current || processing.current) latest.current.speech.pause()
  }
  const resetBuffer = () => {
    resetQueue.current = resetQueue.current
      .then(async () => {
        if (!live.current) return
        resetting.current = true
        try {
          await vadRef.current?.pause()
          if (valid()) await vadRef.current?.start()
        } finally {
          resetting.current = false
        }
      })
      .catch((error: unknown) => {
        if (live.current) {
          log('Не удалось очистить аудиобуфер.', { error: String(error) })
          latest.current.onClose()
        }
      })
    return resetQueue.current
  }
  async function recover() {
    await resetBuffer()
    if (valid()) {
      await latest.current.speech.resume()
      phase(latest.current.speech.speaking ? 'simultaneous' : 'listening')
    }
  }
  async function segment(samples: Float32Array) {
    clearTimeout(speechTimer.current)
    if (!valid() || processing.current || resetting.current || !utterance.current) {
      samples.fill(0)
      return
    }
    utterance.current = false
    processing.current = true
    phase('transcribing')
    const controller = new AbortController()
    request.current = controller
    const start = performance.now()
    try {
      const stats = voiceAudioStats(samples)
      const model = latest.current.settings.sttModel
      const audio = encodeVoiceWAV(samples)
      samples.fill(0)
      const form = new FormData()
      form.append('file', audio, 'command.wav')
      form.append('model', model)
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(18000)])
      const response = await fetch(base + '/api/v1/simulation/transcriptions', {
        method: 'POST',
        body: form,
        signal,
      })
      if (!response.ok) throw new Error('Не удалось распознать команду; озвучка возобновлена')
      const result = (await response.json()) as { text: string; stt_ms: number; model?: string }
      log('Транскрибация завершена.', {
        ...stats,
        stt_model: result.model ?? model,
        stt_model_confirmed: Boolean(result.model),
        stt_language_hint: 'ru',
        stt_ms: result.stt_ms,
        stt_roundtrip_ms: Math.round(performance.now() - start),
      })
      if (!valid() || controller.signal.aborted) return
      const commandStart = performance.now()
      const decisionResponse = await fetch(base + '/api/v1/simulation/voice/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({ token: token.current, request_id: crypto.randomUUID(), text: result.text }),
      })
      if (decisionResponse.status === 409) {
        latest.current.onClose()
        return
      }
      if (!decisionResponse.ok) throw new Error('Не удалось проверить команду; озвучка возобновлена')
      const decision = (await decisionResponse.json()) as VoiceDecision
      if (!valid() || controller.signal.aborted) return
      if (
        decision.order_id !== props.orderId ||
        decision.generation !== props.generation ||
        decision.revision !== props.revision
      )
        throw new Error('Ответ команды относится к другому предложению')
      log('Голосовая команда проверена.', {
        action: decision.action,
        transcript: result.text,
        command_id: decision.command_id,
        command_api_ms: Math.round(performance.now() - commandStart),
      })
      if (decision.action === 'UNKNOWN') {
        await recover()
        return
      }
      // Cancel pending synthesis before applying a valid command. No late audio
      // can resume after an order mutation, STOP, or REPEAT.
      latest.current.speech.stop()
      await resetBuffer()
      if (!valid()) return
      if (decision.action === 'REPEAT') {
        announce()
        return
      }
      if (decision.action === 'STOP') {
        phase('listening')
        return
      }
      const applied = latest.current.onDecision(decision, result.text)
      log('Выполнение голосовой команды.', {
        action: decision.action,
        applied,
        command_apply_ms: Math.round(performance.now() - commandStart),
      })
      if (applied) {
        finished.current = true
        await vadRef.current?.pause()
      }
    } catch (error) {
      if (valid() && !controller.signal.aborted) {
        log(error instanceof Error ? error.message : 'Ошибка голосовой команды')
        await recover()
      }
    } finally {
      samples.fill(0)
      if (request.current === controller) request.current = null
      processing.current = false
    }
  }
  const vad = useMicVAD({
    startOnLoad: false,
    model: 'v5',
    baseAssetPath: '/vad/',
    onnxWASMBasePath: '/vad/',
    ortConfig: (ort) => {
      ort.env.wasm.numThreads = 1
    },
    positiveSpeechThreshold: 0.8,
    negativeSpeechThreshold: 0.45,
    preSpeechPadMs: 1000,
    minSpeechMs: 160,
    redemptionMs: 700,
    submitUserSpeechOnPause: false,
    getStream: async () => {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      if (!live.current) {
        media.getTracks().forEach((track) => track.stop())
        throw new Error('Сессия завершена')
      }
      stream.current = media
      const settings = media.getAudioTracks()[0]?.getSettings()
      log('Микрофон full-duplex включён.', { settings })
      return media
    },
    // Buffer resets disconnect the VAD source but retain the physical mic track.
    pauseStream: async () => {},
    resumeStream: async (media) => media,
    onSpeechStart: () => {
      if (!valid() || processing.current || resetting.current) return
      utterance.current = true
      const start = performance.now()
      latest.current.speech.pause()
      log('VAD: озвучка приостановлена.', {
        vad_to_pause_ms: performance.now() - start,
        vad_frame_ms: 32,
        pre_roll_ms: 1000,
      })
      speechTimer.current = setTimeout(() => {
        if (!valid()) return
        utterance.current = false
        log('Слишком длинная реплика: команда отклонена.')
        void recover()
      }, 11000)
    },
    onVADMisfire: () => {
      if (!valid() || processing.current || resetting.current) return
      clearTimeout(speechTimer.current)
      utterance.current = false
      log('VAD: короткий шумовой фрагмент отклонён.')
      void recover()
    },
    onSpeechEnd: (audio) => {
      void segment(audio)
    },
  })
  useLayoutEffect(() => {
    vadRef.current = vad
  })
  useEffect(() => {
    live.current = true
    finished.current = false
    phase('preparing')
    return () => {
      live.current = false
      clearTimeout(speechTimer.current)
      request.current?.abort()
      stream.current?.getTracks().forEach((track) => track.stop())
      stream.current = null
      latest.current.speech.stop()
      if (token.current)
        void fetch(base + '/api/v1/simulation/voice/offers', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: token.current }),
          keepalive: true,
        }).catch(() => {})
    }
  }, [])
  useEffect(() => {
    if (vad.loading) return
    if (vad.errored) {
      log('Не удалось загрузить локальный VAD.', { error: vad.errored })
      latest.current.onClose()
      return
    }
    let canceled = false
    const controller = new AbortController()
    async function start() {
      try {
        const p = latest.current
        const response = await fetch(base + '/api/v1/simulation/voice/offers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            order_id: p.orderId,
            generation: p.generation,
            revision: p.revision,
            price: p.price,
            narration: p.narration,
          }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
        if (!response.ok) throw new Error('Не удалось привязать голосовую сессию к заказу')
        const offer = (await response.json()) as { token: string }
        if (canceled || !valid()) {
          void fetch(base + '/api/v1/simulation/voice/offers', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(offer),
          }).catch(() => {})
          return
        }
        token.current = offer.token
        await vad.start()
        if (!canceled && valid()) announce()
      } catch (error) {
        if (!canceled && live.current) {
          log(error instanceof Error ? error.message : 'Микрофон недоступен')
          latest.current.onClose()
        }
      }
    }
    void start()
    const deadline = latest.current.waitForDecision
      ? undefined
      : setTimeout(() => {
          if (valid()) latest.current.onClose()
        }, 44000)
    const hide = () => {
      if (document.hidden) latest.current.onClose()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      canceled = true
      controller.abort()
      clearTimeout(deadline)
      document.removeEventListener('visibilitychange', hide)
    }
    // The mounted component is keyed by immutable order/generation/revision.
    // Callbacks read current UI state through latest rather than restarting mic.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vad.loading, vad.errored, vad.start])
  return null
}
