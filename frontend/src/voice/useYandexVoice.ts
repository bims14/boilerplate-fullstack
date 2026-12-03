import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { normalizeSpeechEcho, parseFastCommand, type SpeechSettings } from './speech'
import { decodePCM, pcmBase64, YandexAudioPlayer, yandexSampleRate } from './yandexAudio'
import type { YandexBinding, YandexCommandResult } from './yandexCommands'
import { startLocalSpeechClock, type SpeechEndpoint } from './localSpeechClock'
import { conciseSpeech, deliveryDetails, type SpeechOffer, type SpeechPlaybackOptions } from './voiceDelivery'

const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
interface Options {
  enabled: boolean
  context: string
  getBinding: () => YandexBinding
  onCommand: (text: string, binding: YandexBinding, signal: AbortSignal) => Promise<YandexCommandResult>
  onDiagnostic: (text: string, details: Record<string, unknown>) => void
  isOfferCurrent?: (offer: YandexOffer) => boolean
}
export type YandexOffer = SpeechOffer
interface Announcement {
  cancelled?: boolean
  recoveries?: number
  rate?: number
  generatedDone?: boolean
  receivedAudio?: boolean
  playback?: SpeechPlaybackOptions
  text: string
  id?: string
  started?: boolean
  interrupted?: boolean
  finished?: boolean
  detailed?: boolean
  turn?: Turn
  offer?: YandexOffer
}
interface Turn {
  id: string
  binding: YandexBinding
  controller: AbortController
  stoppedAt: number
  speechEndedAt?: number
  localSpeech?: SpeechEndpoint
  measured?: boolean
  replyAssigned?: boolean
  expectsResponse?: boolean
  expectationLogged?: boolean
  missingLogged?: boolean
  result?: Promise<YandexCommandResult>
  responseDone: boolean
  timeout?: ReturnType<typeof setTimeout>
}

interface YandexSession {
  controller: AbortController
  ws?: WebSocket
  context: AudioContext
  stream?: MediaStream
  capture?: AudioWorkletNode
  source?: MediaStreamAudioSourceNode
  mute?: GainNode
  player: YandexAudioPlayer
  ready: boolean
  turn?: Turn
  response?: string
  responseTurn?: Turn
  cancelling: boolean
  cancelEvent?: { id: string; responseId: string }
  responses: Map<string, Turn | null>
  seen: Set<string>
  userSpeaking: boolean
  announcement?: Announcement
  localClock?: Awaited<ReturnType<typeof startLocalSpeechClock>>
  vadSilenceMs?: number
  sessionId: string
  announcedOffers: Set<string>
  staleOffers: Set<string>
  narration: string
  narrationAt: number
  narrationComplete: boolean
  requestedAt: number
  completion?: () => void
  handshakeTimeout?: ReturnType<typeof setTimeout>
}

export function useYandexVoice(options: Options) {
  const latest = useRef(options)
  useLayoutEffect(() => {
    latest.current = options
  })
  const [status, setStatus] = useState<'idle' | 'connecting' | 'listening'>('idle')
  const [error, setError] = useState('')
  const [speaking, setSpeaking] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [inputSpeaking, setInputSpeaking] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [latency, setLatency] = useState<number | null>(null)
  const session = useRef<YandexSession | null>(null)
  const log = (text: string, details: Record<string, unknown> = {}) =>
    latest.current.onDiagnostic(text, {
      provider: 'yandex',
      tts_provider: 'yandex_agent',
      measurement_version: 2,
      client_perf_ms: Math.round(performance.now()),
      captured_at: new Date().toISOString(),
      session_id: session.current?.sessionId,
      ...details,
    })
  function send(event: object) {
    const s = session.current
    if (s?.ws?.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify(event))
  }
  function clearAudio() {
    session.current?.player.clear()
    setSpeaking(false)
  }
  function interruptPlayback(reason: string) {
    const a = session.current?.announcement
    if (a && !a.cancelled) {
      a.cancelled = true
      setPreparing(false)
      send({ type: 'app.tts.cancel', event_id: a.id })
    }
    if (a?.started && !a.interrupted && !a.finished) {
      a.interrupted = true
      log('Озвучка прервана.', {
        event: 'speech_interrupted',
        utterance_id: a.id,
        order_id: a.offer?.orderId,
        reason,
      })
    }
  }
  function cancelMeasurement(reason: string) {
    const s = session.current
    const turn = s?.announcement?.turn ?? s?.turn
    if (turn?.expectationLogged && !turn.measured && !turn.missingLogged) {
      turn.missingLogged = true
      log('Ответ отменён до замера.', {
        item_id: turn.id,
        real_ts_missing_reason: ['tts_provider_error', 'empty_audio_response'].includes(reason)
          ? reason
          : 'playback_cancelled',
        reason,
      })
    }
  }
  function cancelResponse() {
    const s = session.current
    if (s?.response && !s.cancelling) {
      s.cancelling = true
      s.cancelEvent = { id: crypto.randomUUID(), responseId: s.response }
      send({ type: 'response.cancel', event_id: s.cancelEvent.id, response_id: s.response })
    }
  }
  function stop() {
    const s = session.current
    if (!s) return
    interruptPlayback('stopped')
    setPreparing(false)
    cancelMeasurement('stopped')
    cancelResponse()
    s.responses.clear()
    clearAudio()
    s.completion?.()
    s.completion = undefined
  }
  function disconnect() {
    const s = session.current
    interruptPlayback('disconnected')
    setPreparing(false)
    cancelMeasurement('disconnected')
    session.current = null
    if (s) {
      s.controller.abort()
      s.turn?.controller.abort()
      clearTimeout(s.handshakeTimeout)
      clearTimeout(s.turn?.timeout)
      void s.localClock?.destroy().catch(() => {})
      s.ws?.close()
      s.player.clear()
      s.capture?.disconnect()
      s.source?.disconnect()
      s.mute?.disconnect()
      s.stream?.getTracks().forEach((track) => track.stop())
      void s.context.close().catch(() => {})
      s.completion?.()
    }
    setStatus('idle')
    setInputSpeaking(false)
    setSpeaking(false)
    setProcessing(false)
  }
  function fail(message: string) {
    log(message)
    disconnect()
    setError(message)
  }
  function announce(text: string, meta: Omit<Announcement, 'text'> = {}) {
    const s = session.current
    if (!s || !s.ready || s.userSpeaking || !text) return
    if (meta.offer && !meta.offer.profitable) {
      log('Невыгодное уведомление оставлено без озвучки.', {
        event: 'speech_suppressed',
        reason: 'unprofitable_offer',
        order_id: meta.offer.orderId,
      })
      s.completion?.()
      s.completion = undefined
      return
    }
    text = conciseSpeech(text, meta.detailed)
    if (!text.trim()) {
      s.completion?.()
      s.completion = undefined
      return
    }
    if (meta.turn && !meta.turn.expectationLogged) {
      meta.turn.expectationLogged = true
      log('Яндекс: ожидается озвучка ответа на команду.', { item_id: meta.turn.id, expects_response: true })
    }
    if (meta.offer && latest.current.isOfferCurrent?.(meta.offer) === false) {
      log('Устаревшее объявление отменено до воспроизведения.', {
        event: 'stale_announcement',
        phase: 'request',
        order_id: meta.offer.orderId,
      })
      return
    }
    if (meta.playback?.isCurrent?.() === false) {
      log('Устаревший подробный ответ отменён.', {
        event: 'stale_announcement',
        phase: 'request',
        order_id: meta.playback.orderId,
      })
      return
    }
    interruptPlayback('replaced')
    clearAudio()
    s.narration = text
    setError('')
    setPreparing(true)
    s.announcement = {
      text,
      ...meta,
      id: crypto.randomUUID(),
      started: false,
      interrupted: false,
      finished: false,
    }
    s.narrationAt = performance.now()
    s.narrationComplete = false
    s.requestedAt = performance.now()
    log('Яндекс: запрос служебной озвучки.', {
      event: 'speech_requested',
      utterance_id: s.announcement.id,
      requested_text: text,
      item_id: meta.turn?.id,
      order_id: meta.offer?.orderId,
    })
    send({ type: 'app.announcement', event_id: s.announcement.id, text })
  }

  function audibleStart(s: YandexSession, announcement: Announcement, audibleAt: number) {
    const live = () => session.current === s && !s.controller.signal.aborted
    if (!live() || s.announcement !== announcement || announcement.cancelled) return
    const offer = announcement?.offer
    if (
      (offer && latest.current.isOfferCurrent?.(offer) === false) ||
      announcement.playback?.isCurrent?.() === false
    ) {
      if (!offer) {
        stop()
        log('Устаревший подробный ответ остановлен.', {
          event: 'stale_announcement',
          phase: 'output',
          utterance_id: announcement.id,
          order_id: announcement.playback?.orderId,
        })
        return
      }
      const key = `${offer.generation}:${offer.orderId}`
      if (offer.profitable && !s.staleOffers.has(key)) {
        s.staleOffers.add(key)
        log('Обнаружена озвучка устаревшего выгодного заказа.', {
          stale_offer_started: true,
          event: 'stale_announcement',
          phase: 'output',
          utterance_id: announcement.id,
          offer_key: key,
          order_id: offer.orderId,
          session_id: s.sessionId,
        })
      }
      stop()
      return
    }
    if (!announcement.started) {
      announcement.started = true
      log('Начало озвучки.', {
        ...deliveryDetails(announcement.id!, announcement.text, offer, announcement.detailed),
        order_id: offer?.orderId ?? announcement.playback?.orderId ?? announcement.turn?.binding.orderId,
        generation:
          offer?.generation ?? announcement.playback?.generation ?? announcement.turn?.binding.generation,
        item_id: announcement.turn?.id,
        order_available: offer ? true : announcement.playback?.isCurrent?.(),
        playback_start_perf_ms: audibleAt,
      })
    }
    const command = announcement?.turn
    // Local VAD confirmation may finish just after the server's
    // endpoint event. Only accept frames preceding that endpoint.
    if (
      command?.speechEndedAt === undefined &&
      command?.localSpeech?.valid &&
      command.localSpeech.endedAt <= command.stoppedAt
    )
      command.speechEndedAt = command.localSpeech.endedAt
    if (command && !command.measured && command.speechEndedAt === undefined && !command.missingLogged) {
      command.missingLogged = true
      const reason = !s.localClock
        ? 'local_vad_unavailable'
        : !command.localSpeech
          ? 'local_segment_missing'
          : !command.localSpeech.valid
            ? 'local_segment_unconfirmed'
            : 'endpoint_after_server_stop'
      log('Ответ воспроизводится без надёжной отметки конца речи.', {
        item_id: command.id,
        real_ts_missing_reason: reason,
      })
    }
    if (
      command &&
      !command.measured &&
      !command.controller.signal.aborted &&
      command.speechEndedAt !== undefined
    ) {
      const elapsed = audibleAt - command.speechEndedAt
      if (elapsed < 0) return
      command.measured = true
      log('Яндекс: начало воспроизведения ответа на команду.', {
        event: 'response_latency',
        real_ts: Math.round(elapsed) / 1000,
        response_latency_ms: Math.round(elapsed),
        item_id: command.id,
        session_id: s.sessionId,
        measurement_source: 'local_silero_to_browser_output',
        playback_start_source: 'web_audio_output',
        speech_end_perf_ms: command.speechEndedAt,
        playback_start_perf_ms: audibleAt,
      })
    }
  }
  async function connect() {
    if (session.current || !latest.current.enabled) return
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
      setError('Для Яндекса нужен браузер с микрофоном и Web Audio, HTTPS или localhost.')
      return
    }
    setError('')
    setStatus('connecting')
    // Created/resumed inside the click handler for mobile autoplay policies.
    const context = new AudioContext({ sampleRate: yandexSampleRate })
    const s: YandexSession = {
      controller: new AbortController(),
      context,
      player: new YandexAudioPlayer(context),
      ready: false,
      responses: new Map(),
      seen: new Set(),
      userSpeaking: false,
      narration: '',
      narrationAt: -Infinity,
      narrationComplete: false,
      requestedAt: 0,
      cancelling: false,
      sessionId: crypto.randomUUID(),
      staleOffers: new Set(),
      announcedOffers: new Set(),
    }
    session.current = s
    const live = () => session.current === s && !s.controller.signal.aborted
    const start = performance.now()
    const timeout = setTimeout(() => {
      if (live() && !s.ready) fail('Яндекс не подтвердил готовность сессии за 20 секунд.')
    }, 20000)
    s.handshakeTimeout = timeout
    try {
      await context.resume()
      if (!live()) return
      if (context.sampleRate !== yandexSampleRate) throw new Error('Браузер не поддерживает аудио 44,1 кГц.')
      const ticketResponse = await fetch(base + '/api/v1/simulation/yandex/ticket', {
        method: 'POST',
        signal: s.controller.signal,
      })
      const ticket = (await ticketResponse.json()) as { ticket?: string; error?: string }
      if (!ticketResponse.ok || !ticket.ticket)
        throw new Error(ticket.error || 'Не удалось подключить Яндекс.')
      if (!live()) return
      const media = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      if (!live()) {
        media.getTracks().forEach((track) => track.stop())
        return
      }
      s.stream = media
      await context.audioWorklet.addModule('/audio/yandex-pcm.worklet.js')
      if (!live()) return
      try {
        const clock = await startLocalSpeechClock(context, media)
        if (!live()) {
          await clock.destroy()
          return
        }
        s.localClock = clock
        log('Локальные аудиочасы VAD готовы для real_ts.', { local_vad_ready: true })
      } catch {
        if (!live()) return
        log('Локальный VAD недоступен: real_ts не измеряется; голосовой режим работает.', {
          local_vad_ready: false,
        })
      }
      const url = new URL(base + '/api/v1/simulation/yandex/realtime', window.location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      url.searchParams.set('ticket', ticket.ticket)
      const ws = new WebSocket(url)
      s.ws = ws
      s.source = context.createMediaStreamSource(media)
      s.capture = new AudioWorkletNode(context, 'yandex-pcm')
      s.mute = context.createGain()
      s.mute.gain.value = 0
      s.source.connect(s.capture)
      s.capture.connect(s.mute).connect(context.destination)
      s.capture.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (!live() || !s.ready || ws.readyState !== WebSocket.OPEN) return
        if (ws.bufferedAmount > 256 * 1024) {
          fail('Соединение с Яндексом не успевает передавать звук. Подключитесь повторно.')
          return
        }
        send({ type: 'input_audio_buffer.append', audio: pcmBase64(event.data) })
      }
      ws.onerror = () => {
        if (live())
          fail('Не удалось открыть сессию Яндекса. Проверьте ключ, права, баланс и WebSocket-прокси.')
      }
      ws.onclose = () => {
        if (live()) fail('Сессия Яндекса завершена. Нажмите микрофон для повторного подключения.')
      }
      ws.onmessage = (event) => {
        if (!live()) return
        try {
          const message = JSON.parse(String(event.data))
          switch (message.type) {
            case 'session.updated':
              if (Number.isFinite(message.vad_silence_ms) && message.vad_silence_ms >= 0)
                s.vadSilenceMs = message.vad_silence_ms
              if (!s.ready) {
                clearTimeout(timeout)
                s.ready = true
                setStatus('listening')
                send({ type: 'app.context', text: latest.current.context })
                log('Яндекс Realtime подключён. Микрофон работает во время озвучки.', {
                  connect_ms: Math.round(performance.now() - start),
                  input: media.getAudioTracks()[0]?.getSettings(),
                })
              }
              break
            case 'input_audio_buffer.speech_started': {
              setInputSpeaking(true)
              setPreparing(false)
              interruptPlayback('speech_detected')
              const pauseStart = performance.now()
              s.player.clear()
              setSpeaking(false)
              setProcessing(true)
              if (s.turn?.expectationLogged && !s.turn.measured && !s.turn.missingLogged) {
                s.turn.missingLogged = true
                log('Замер ответа прерван новой речью.', {
                  item_id: s.turn.id,
                  real_ts_missing_reason: 'response_interrupted',
                })
              }
              clearTimeout(s.turn?.timeout)
              s.turn?.controller.abort()
              s.turn = {
                id: message.item_id,
                binding: latest.current.getBinding(),
                controller: new AbortController(),
                stoppedAt: 0,
                localSpeech: s.localClock?.claim(),
                responseDone: false,
              }
              s.userSpeaking = true
              s.responses.clear()
              // Preserve queued PCM for noise recovery, but cancel generation.
              // Server VAD cancels generation; invalidate local playback now.
              log('Яндекс VAD: озвучка приостановлена.', {
                vad_to_pause_ms: performance.now() - pauseStart,
                item_id: message.item_id,
                screen_mode: s.turn.binding.mode,
              })
              break
            }
            case 'input_audio_buffer.speech_stopped': {
              setInputSpeaking(false)
              s.userSpeaking = false
              const turn = s.turn
              if (turn && turn.id === message.item_id) {
                turn.stoppedAt = performance.now()
                const candidate = s.localClock?.claim()
                if (candidate && (!turn.localSpeech || (!turn.localSpeech.valid && candidate.valid)))
                  turn.localSpeech = candidate
                const endpoint = turn.localSpeech
                if (endpoint?.valid && endpoint.endedAt <= turn.stoppedAt)
                  turn.speechEndedAt = endpoint.endedAt
                log('Конец фразы: сверка локальных аудиочасов.', {
                  item_id: turn.id,
                  server_audio_end_ms: message.audio_end_ms,
                  vad_silence_ms: s.vadSilenceMs,
                  speech_end_perf_ms: turn.speechEndedAt ?? null,
                  speech_stopped_received_perf_ms: turn.stoppedAt,
                  endpoint_source: turn.speechEndedAt === undefined ? 'unavailable' : 'local_silero',
                })
                turn.timeout = setTimeout(() => {
                  if (live() && s.turn === turn && !turn.result) {
                    turn.controller.abort()
                    setProcessing(false)
                    setInputSpeaking(false)
                    cancelResponse()
                    log('Транскрипция не получена; микрофон продолжает работать.', {
                      event: 'stt_timeout',
                      item_id: turn.id,
                    })
                  }
                }, 15000)
              }
              break
            }
            case 'conversation.item.input_audio_transcription.completed': {
              const turn = s.turn
              if (!turn || turn.id !== message.item_id || turn.result || turn.controller.signal.aborted) break
              clearTimeout(turn.timeout)
              const text = String(message.transcript ?? '').trim()
              const input = normalizeSpeechEcho(text),
                output = normalizeSpeechEcho(s.narration)
              const echo = Boolean(
                input &&
                output &&
                performance.now() - s.narrationAt < 90000 &&
                (output.includes(input) || input.includes(output)),
              )
              const commandStart = performance.now()
              log('Яндекс: транскрибация завершена.', {
                item_id: turn.id,
                transcript: text,
                stt_after_silence_ms: turn.stoppedAt ? Math.round(commandStart - turn.stoppedAt) : null,
                echo,
              })
              if (text && !echo) {
                const intent = parseFastCommand(text)
                const refersToOrder =
                  ['accept', 'skip', 'bid', 'select', 'announce', 'suggest'].includes(intent.kind) ||
                  /^(?:дима[\s,.:!?]*)?повтори(?:\s+заказ)?[.!?]?$/i.test(text)
                const endpoint = turn.localSpeech?.valid ? turn.localSpeech : s.localClock?.claim()
                const endedAt =
                  turn.speechEndedAt ??
                  (endpoint?.valid && endpoint.endedAt <= turn.stoppedAt ? endpoint.endedAt : undefined)
                if (endedAt !== undefined) turn.speechEndedAt = endedAt
                log('Фраза водителя.', {
                  event: 'driver_speech',
                  item_id: turn.id,
                  transcript: text,
                  generation: turn.binding.generation,
                  order_id: refersToOrder
                    ? intent.orderIndex === undefined
                      ? turn.binding.orderId
                      : turn.binding.orders[intent.orderIndex - 1]?.id
                    : undefined,
                  bid: intent.kind === 'bid' && !intent.bidChange ? intent.price : undefined,
                  speech_end_perf_ms: endedAt,
                })
              }
              turn.result = echo
                ? Promise.resolve({ ok: false, silent: true, message: 'Эхо отклонено' })
                : latest.current
                    .onCommand(text, turn.binding, turn.controller.signal)
                    .catch((err: unknown) => ({
                      ok: false,
                      message: err instanceof Error ? err.message : 'Действие не выполнено.',
                    }))
              void turn.result.then((result) => {
                if (!live() || s.turn !== turn || turn.controller.signal.aborted) return
                setProcessing(false)
                turn.expectsResponse = Boolean(
                  (result.ok && !result.silent) || result.repeat || result.clarification,
                )
                log('Яндекс: результат команды.', {
                  ...result,
                  command_ms: Math.round(performance.now() - commandStart),
                  command_response_ms:
                    result.ok && turn.stoppedAt ? Math.round(performance.now() - turn.stoppedAt) : null,
                  item_id: turn.id,
                  session_id: s.sessionId,
                  response_intended: turn.expectsResponse,
                })
                if (result.ok) {
                  s.player.clear()
                  if (result.repeat) {
                    turn.replyAssigned = true
                    announce(s.narration, { turn, detailed: true, offer: s.announcement?.offer })
                  }
                } else {
                  // Unknown/noise cannot change an order or replace its narration.
                  cancelResponse()
                  s.responses.clear()
                  if (result.clarification) {
                    turn.replyAssigned = true
                    s.player.clear()
                    announce(result.message, { turn })
                  } else if (
                    !echo &&
                    !result.silent &&
                    s.narration &&
                    !s.narrationComplete &&
                    s.announcement?.started &&
                    (s.announcement.recoveries ?? 0) < 1
                  ) {
                    const previous = s.announcement
                    announce(s.narration, {
                      offer: previous.offer,
                      playback: previous.playback,
                      rate: previous.rate,
                      recoveries: (previous.recoveries ?? 0) + 1,
                    })
                  } else {
                    setSpeaking(false)
                  }
                }
              })
              break
            }
            case 'response.created': {
              const id = message.response?.id
              if (typeof id !== 'string') break
              if (message.response?.metadata?.app_announcement === true) {
                // The backend owns this correlation, not an LLM-generated id.
                if (
                  id !== s.announcement?.id ||
                  message.response.metadata.request_id !== id ||
                  s.announcement.cancelled
                )
                  break
                break
              }
              s.response = id
              s.cancelling = false
              s.responseTurn = s.turn
              if (s.turn && !s.userSpeaking) s.responses.set(id, s.turn)
              break
            }
            case 'response.output_audio.delta': {
              const a = s.announcement
              if (!a || a.cancelled || a.finished || s.userSpeaking || message.response_id !== a.id) break
              if (
                (a.offer && latest.current.isOfferCurrent?.(a.offer) === false) ||
                a.playback?.isCurrent?.() === false
              ) {
                stop()
                break
              }
              const samples = decodePCM(message.delta)
              a.receivedAudio = a.receivedAudio || samples.some((v) => Math.abs(v) > 0.0001)
              s.player.append(samples, (audibleAt) => {
                audibleStart(s, a, audibleAt)
                if (s.announcement === a && !a.cancelled && !a.finished) {
                  setSpeaking(true)
                  setPreparing(false)
                  setLatency(Math.round(audibleAt - s.requestedAt))
                }
              })
              break
            }
            case 'response.output_audio_transcript.done': {
              const a = s.announcement
              if (
                a &&
                !a.cancelled &&
                message.response_id === a.id &&
                typeof message.transcript === 'string'
              ) {
                log('Текст служебного агента.', {
                  event: 'speech_transcript',
                  utterance_id: a.id,
                  generated_text: message.transcript,
                  text_source: 'provider_transcript',
                })
              }
              break
            }
            // Autonomous speech from the microphone agent never enters playback.
            case 'response.audio.delta':
            case 'response.audio_transcript.delta':
            case 'response.output_audio_transcript.delta':
            case 'response.audio_transcript.done':
              break
            case 'response.output_item.done': {
              const item = message.item
              if (item?.type !== 'function_call' || !item.call_id || s.seen.has(item.call_id)) break
              s.seen.add(item.call_id)
              const turn = s.responses.get(message.response_id)
              // Transcription and tool calls are asynchronous. Wait briefly for
              // the final transcript rather than trusting model arguments.
              void (async () => {
                const deadline = performance.now() + 4000
                while (
                  live() &&
                  turn &&
                  !turn.result &&
                  !turn.controller.signal.aborted &&
                  performance.now() < deadline
                )
                  await new Promise((resolve) => setTimeout(resolve, 25))
                const result =
                  item.name === 'execute_command' && turn?.result
                    ? await turn.result
                    : { ok: false, silent: true, message: 'Нет подтверждённой транскрипции команды.' }
                if (!live() || (turn && (turn !== s.turn || turn.controller.signal.aborted))) return
                // The application's committed action log owns confirmation
                // playback. No second autonomous model response can duplicate it.
                send({
                  type: 'app.tool_result',
                  call_id: item.call_id,
                  output: JSON.stringify({ ...result, silent: true }),
                })
              })().catch(() => {
                if (live()) fail('Ошибка обработки команды Яндекса.')
              })
              break
            }
            case 'response.done': {
              const id = message.response?.id
              const a = s.announcement
              if (a && id === a.id && !a.cancelled) {
                a.generatedDone = true
                setPreparing(false)
                if (!a.receivedAudio || message.response?.status !== 'completed') {
                  const reason =
                    message.response?.status === 'failed' ? 'tts_provider_error' : 'empty_audio_response'
                  log('Служебная озвучка не завершена.', {
                    event: 'speech_not_started',
                    utterance_id: a.id,
                    reason,
                  })
                  cancelMeasurement(reason)
                  setError('Не удалось получить озвучку агента. Микрофон продолжает работать.')
                  // No automatic re-request: never loop or replay an order action.
                }
              }

              if (s.response === id) {
                if (s.responseTurn) s.responseTurn.responseDone = true
                s.response = undefined
                s.responseTurn = undefined
                s.cancelling = false
              }
              s.responses.delete(id)
              break
            }
            case 'error':
              if (message.error?.code === 'response_cancel_not_active') {
                // Server VAD or response completion can win the cancellation
                // race. Never close the mic or discard a newer response.
                const cancel = s.cancelEvent
                if (cancel && message.error.event_id === cancel.id && s.response === cancel.responseId) {
                  if (s.responseTurn) s.responseTurn.responseDone = true
                  s.responses.delete(cancel.responseId)
                  s.response = undefined
                  s.responseTurn = undefined
                  s.cancelling = false
                }
                log('Яндекс: ответ уже завершён; повторная отмена не требуется.', {
                  code: message.error.code,
                })
                break
              }
              fail(message.error?.message || 'Ошибка голосового агента Яндекса.')
              break
          }
        } catch {
          fail('Некорректный ответ голосового агента Яндекса.')
        }
      }
    } catch (err) {
      if (live()) fail(err instanceof Error ? err.message : 'Не удалось подключить Яндекс.')
    } finally {
      // Keep the handshake timeout until session.updated, not only until open.
      if (!live()) clearTimeout(timeout)
    }
  }
  const disconnectRef = useRef(disconnect)
  useLayoutEffect(() => {
    disconnectRef.current = disconnect
  })
  useEffect(() => {
    if (!options.enabled) disconnectRef.current()
    // The enabled transition owns the session lifetime; callback refs stay fresh.
  }, [options.enabled])
  useEffect(() => {
    if (session.current?.ready) send({ type: 'app.context', text: options.context })
  }, [options.context])
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) disconnectRef.current()
    }
    document.addEventListener('visibilitychange', hidden)
    const timer = setInterval(() => {
      const s = session.current
      const a = s?.announcement
      if (
        !s ||
        !a ||
        a.cancelled ||
        a.finished ||
        !a.generatedDone ||
        s.player.remaining > 0 ||
        s.player.pendingOutputStarts
      )
        return
      a.finished = true
      s.narrationComplete = true
      setSpeaking(false)
      setPreparing(false)
      if (a.started) log('Озвучка завершена.', { event: 'speech_finished', utterance_id: a.id })
      s.completion?.()
      s.completion = undefined
    }, 100)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', hidden)
      disconnectRef.current()
    }
  }, [])
  return {
    status,
    processing,
    inputSpeaking,
    connect,
    disconnect,
    speakOffer: (text: string, offer: YandexOffer) => {
      const s = session.current
      if (
        !s?.ready ||
        s.userSpeaking ||
        !offer.profitable ||
        latest.current.isOfferCurrent?.(offer) === false
      )
        return
      const key = `${offer.generation}:${offer.orderId}:${offer.revision}:${offer.price ?? ''}`
      if (s.announcedOffers.has(key)) return
      if (s.announcedOffers.size >= 1000) s.announcedOffers.delete(s.announcedOffers.values().next().value!)
      s.announcedOffers.add(key)
      announce(text, { offer })
    },
    speech: {
      error,
      speaking,
      latency,
      preparing: status === 'connecting' || preparing ? 1 : 0,
      speak: async (
        text: string,
        settings: SpeechSettings,
        onFinished?: () => void,
        playback: SpeechPlaybackOptions = {},
      ) => {
        const s = session.current
        if (!s?.ready) {
          onFinished?.()
          return
        }
        s.completion?.()
        s.completion = onFinished
        // A reducer commit can start playback before onCommand's promise
        // continuation runs. Bind the pending command too, not only its result.
        const turn =
          s.turn &&
          !s.turn.replyAssigned &&
          (s.turn.expectsResponse === true || (s.turn.expectsResponse === undefined && s.turn.result))
            ? s.turn
            : undefined
        if (turn) turn.replyAssigned = true
        announce(text, {
          rate: settings.rate,
          turn,
          detailed: playback.detailed,
          offer: playback.offer,
          playback,
        })
      },
      stop,
      pause: () => {
        interruptPlayback('paused')
        session.current?.player.pause()
        setSpeaking(false)
      },
      resume: async () => {
        const s = session.current
        if (s?.announcement?.cancelled && !s.narrationComplete)
          announce(s.narration, { offer: s.announcement.offer })
        else {
          s?.player.resume()
          setSpeaking((s?.player.remaining ?? 0) > 0)
        }
      },
      duck: (_enabled: boolean) => {},
      prewarm: async (_texts: string[], _settings: SpeechSettings) => {},
      cancelPrewarm: () => {},
      isAssistantTranscript: (text: string) => {
        const input = normalizeSpeechEcho(text),
          output = normalizeSpeechEcho(session.current?.narration ?? '')
        return Boolean(input && output && (output.includes(input) || input.includes(output)))
      },
    },
  }
}
