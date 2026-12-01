import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { normalizeSpeechEcho, type SpeechSettings } from './speech'
import { decodePCM, pcmBase64, YandexAudioPlayer, yandexSampleRate } from './yandexAudio'
import type { YandexBinding, YandexCommandResult } from './yandexCommands'

const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
interface Options {
  enabled: boolean
  context: string
  getBinding: () => YandexBinding
  onCommand: (text: string, binding: YandexBinding, signal: AbortSignal) => Promise<YandexCommandResult>
  onDiagnostic: (text: string, details: Record<string, unknown>) => void
}
interface Turn {
  id: string
  binding: YandexBinding
  controller: AbortController
  stoppedAt: number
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
  waitingResponse: boolean
  outputEpoch: number
  manualEpoch: number
  pendingSay?: string
  narration: string
  narrationAt: number
  narrationComplete: boolean
  requestedAt: number
  firstAudio: boolean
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
  const [latency, setLatency] = useState<number | null>(null)
  const session = useRef<YandexSession | null>(null)
  const log = (text: string, details: Record<string, unknown> = {}) =>
    latest.current.onDiagnostic(text, { provider: 'yandex', ...details })
  function send(event: object) {
    const s = session.current
    if (s?.ws?.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify(event))
  }
  function clearAudio() {
    session.current?.player.clear()
    setSpeaking(false)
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
    s.pendingSay = undefined
    s.outputEpoch++
    cancelResponse()
    s.responses.clear()
    clearAudio()
    s.completion?.()
    s.completion = undefined
  }
  function disconnect() {
    const s = session.current
    session.current = null
    if (s) {
      s.controller.abort()
      s.turn?.controller.abort()
      clearTimeout(s.handshakeTimeout)
      clearTimeout(s.turn?.timeout)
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
    setSpeaking(false)
    setProcessing(false)
  }
  function fail(message: string) {
    log(message)
    disconnect()
    setError(message)
  }
  function announce(text: string) {
    const s = session.current
    if (!s || !s.ready || s.userSpeaking || !text) return
    if (s.response || s.waitingResponse || (s.turn && !s.turn.responseDone)) {
      s.outputEpoch++
      s.pendingSay = text
      cancelResponse()
      s.responses.clear()
      clearAudio()
      return
    }
    s.narration = text
    s.narrationAt = performance.now()
    s.narrationComplete = false
    s.requestedAt = performance.now()
    s.firstAudio = true
    s.waitingResponse = true
    s.manualEpoch = s.outputEpoch
    send({ type: 'app.announcement', text })
    send({ type: 'response.create' })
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
      waitingResponse: false,
      outputEpoch: 0,
      manualEpoch: 0,
      narration: '',
      narrationAt: -Infinity,
      narrationComplete: false,
      requestedAt: 0,
      firstAudio: true,
      cancelling: false,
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
              const pauseStart = performance.now()
              s.player.pause()
              setSpeaking(false)
              setProcessing(true)
              s.pendingSay = undefined
              s.outputEpoch++
              clearTimeout(s.turn?.timeout)
              s.turn?.controller.abort()
              s.turn = {
                id: message.item_id,
                binding: latest.current.getBinding(),
                controller: new AbortController(),
                stoppedAt: 0,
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
              s.userSpeaking = false
              const turn = s.turn
              if (turn && turn.id === message.item_id) {
                turn.stoppedAt = performance.now()
                turn.timeout = setTimeout(() => {
                  if (live() && s.turn === turn && !turn.result)
                    fail('Яндекс не прислал транскрипцию за 15 секунд. Подключитесь повторно.')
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
                transcript: text,
                stt_after_silence_ms: turn.stoppedAt ? Math.round(commandStart - turn.stoppedAt) : null,
                echo,
              })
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
                log('Яндекс: результат команды.', {
                  ...result,
                  command_ms: Math.round(performance.now() - commandStart),
                  item_id: turn.id,
                })
                if (result.ok) {
                  s.player.clear()
                  if (result.repeat) {
                    s.pendingSay = s.narration
                    if (s.response) cancelResponse()
                    else {
                      const text = s.pendingSay
                      s.pendingSay = undefined
                      announce(text)
                    }
                  }
                } else {
                  // Unknown/noise cannot change an order or replace its narration.
                  cancelResponse()
                  s.responses.clear()
                  if (result.clarification) {
                    s.player.clear()
                    announce(result.message)
                  } else if (s.narration && !s.narrationComplete) {
                    s.player.clear()
                    announce(s.narration)
                  } else {
                    s.player.resume()
                    setSpeaking(s.player.remaining > 0)
                  }
                }
              })
              break
            }
            case 'response.created': {
              const id = message.response?.id
              if (typeof id !== 'string') break
              s.response = id
              s.cancelling = false
              const manual = s.waitingResponse
              const turn = manual ? null : s.turn
              s.responseTurn = turn ?? undefined
              s.waitingResponse = false
              if (!s.userSpeaking && (!manual || s.manualEpoch === s.outputEpoch))
                s.responses.set(id, turn ?? null)
              s.requestedAt = performance.now()
              s.firstAudio = true
              break
            }
            case 'response.output_audio.delta': {
              if (!s.responses.has(message.response_id) || s.userSpeaking) break
              const turn = s.responses.get(message.response_id)
              // Only explicit application announcements may play. Autonomous
              // model replies cannot invent successful order actions.
              if (turn) break
              const samples = decodePCM(message.delta)
              s.player.append(samples)
              setSpeaking(true)
              if (s.firstAudio) {
                s.firstAudio = false
                const ms = Math.round(performance.now() - s.requestedAt)
                setLatency(ms)
                log('Яндекс: первый аудиофрагмент.', { tts_first_chunk_ms: ms })
              }
              break
            }
            case 'response.output_audio_transcript.done':
              if (s.responses.has(message.response_id) && s.responses.get(message.response_id) === null) {
                s.narration = String(message.transcript ?? '')
                s.narrationAt = performance.now()
              }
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
              if (s.response === id) {
                if (!s.responseTurn && !s.cancelling && message.response?.status === 'completed')
                  s.narrationComplete = true
                if (s.responseTurn) s.responseTurn.responseDone = true
                s.response = undefined
                s.responseTurn = undefined
                s.cancelling = false
                s.waitingResponse = false
              }
              s.responses.delete(id)
              if (s.pendingSay && !s.userSpeaking && !s.response && (!s.turn || s.turn.responseDone)) {
                const text = s.pendingSay
                s.pendingSay = undefined
                announce(text)
              }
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
                  if (s.pendingSay && !s.userSpeaking && (!s.turn || s.turn.responseDone)) {
                    const text = s.pendingSay
                    s.pendingSay = undefined
                    announce(text)
                  }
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
  useEffect(() => {
    if (!options.enabled) disconnect()
    // The enabled transition owns the session lifetime; callback refs stay fresh.
  }, [options.enabled])
  useEffect(() => {
    if (session.current?.ready) send({ type: 'app.context', text: options.context })
  }, [options.context])
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) disconnect()
    }
    document.addEventListener('visibilitychange', hidden)
    const timer = setInterval(() => {
      const s = session.current
      if (s && !s.response && !s.waitingResponse && s.player.remaining <= 0) {
        setSpeaking(false)
        s.completion?.()
        s.completion = undefined
      }
    }, 100)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      clearInterval(timer)
      disconnect()
    }
  }, [])
  return {
    status,
    processing,
    connect,
    disconnect,
    speech: {
      error,
      speaking,
      latency,
      preparing: status === 'connecting' ? 1 : 0,
      speak: async (text: string, _settings: SpeechSettings, onFinished?: () => void) => {
        const s = session.current
        if (!s?.ready) {
          onFinished?.()
          return
        }
        s.completion?.()
        s.completion = onFinished
        announce(text)
      },
      stop,
      pause: () => {
        session.current?.player.pause()
        setSpeaking(false)
      },
      resume: async () => {
        session.current?.player.resume()
        setSpeaking((session.current?.player.remaining ?? 0) > 0)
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
