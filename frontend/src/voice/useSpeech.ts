import { useEffect, useRef, useState } from 'react'
import { normalizeSpeechEcho, speechRate, type SpeechModel, type SpeechSettings } from './speech'
import { conciseSpeech, deliveryDetails, type SpeechPlaybackOptions } from './voiceDelivery'
const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
export function useSpeech(onDiagnostic?: (text: string, details: Record<string, unknown>) => void) {
  const diagnostic = useRef(onDiagnostic)
  diagnostic.current = onDiagnostic
  const delivery = useRef<{ id: string; started: boolean; done: boolean } | undefined>(undefined)
  const emit = (event: string, details: Record<string, unknown>) =>
    diagnostic.current?.(event, {
      provider: 'tts',
      captured_at: new Date().toISOString(),
      client_perf_ms: performance.now(),
      ...details,
    })
  function interrupt(reason: string) {
    const d = delivery.current
    if (d?.started && !d.done) {
      d.done = true
      emit('Озвучка прервана.', { event: 'speech_interrupted', utterance_id: d.id, reason })
    }
  }
  const cache = useRef(new Map<string, string>()),
    pending = useRef(new Map<string, Promise<string>>()),
    controllers = useRef(new Map<string, AbortController>()),
    held = useRef(false),
    narration = useRef({ text: '', endedAt: -Infinity }),
    audio = useRef<HTMLAudioElement | null>(null),
    generation = useRef({ value: 0 }),
    warmGeneration = useRef(0),
    ducked = useRef(false),
    browserSpeaking = useRef(false),
    completion = useRef<(() => void) | null>(null)
  const [speaking, setSpeaking] = useState(false)
  const [error, setError] = useState(''),
    [latency, setLatency] = useState<number | null>(null),
    [preparing, setPreparing] = useState(0)
  const mounted = useRef(true),
    abort = useRef(new AbortController())
  useEffect(() => {
    mounted.current = true
    abort.current = new AbortController()
    const c = abort.current
    const epoch = generation.current
    const urls = cache.current,
      inflight = pending.current
    return () => {
      mounted.current = false
      epoch.value++
      completion.current?.()
      completion.current = null
      c.abort()
      audio.current?.pause()
      window.speechSynthesis?.cancel()
      urls.forEach((url) => URL.revokeObjectURL(url))
      urls.clear()
      inflight.clear()
    }
  }, [])
  async function prepare(text: string, model: SpeechModel): Promise<string> {
    const key = JSON.stringify([model, text])
    const ready = cache.current.get(key)
    if (ready) return ready
    const existing = pending.current.get(key)
    if (existing) return existing
    if (mounted.current) setPreparing((n) => n + 1)
    const controller = new AbortController()
    controllers.current.set(key, controller)
    const request = (async () => {
      const response = await fetch(base + '/api/v1/simulation/speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model }),
        signal: AbortSignal.any([abort.current.signal, controller.signal, AbortSignal.timeout(18000)]),
      })
      if (!response.ok) {
        let message = 'Озвучка RouterAI недоступна'
        try {
          message = (await response.json()).error || message
        } catch {
          /* proxy failure */
        }
        throw new Error(message)
      }
      const blob = await response.blob()
      if (controller.signal.aborted) throw new DOMException('Отменено', 'AbortError')
      const url = URL.createObjectURL(blob)
      if (!mounted.current) {
        URL.revokeObjectURL(url)
        throw new Error('Отменено')
      }
      if (cache.current.size >= 32) {
        const first = cache.current.keys().next().value
        if (first) {
          URL.revokeObjectURL(cache.current.get(first)!)
          cache.current.delete(first)
        }
      }
      cache.current.set(key, url)
      return url
    })()
    pending.current.set(key, request)
    try {
      return await request
    } finally {
      if (pending.current.get(key) === request) pending.current.delete(key)
      if (controllers.current.get(key) === controller) controllers.current.delete(key)
      if (mounted.current) setPreparing((n) => n - 1)
    }
  }
  function stop() {
    interrupt('stopped')
    if (completion.current) narration.current.endedAt = performance.now()
    held.current = false
    warmGeneration.current++
    controllers.current.forEach((controller) => controller.abort())
    controllers.current.clear()
    pending.current.clear()
    if (mounted.current) setSpeaking(false)
    const done = completion.current
    completion.current = null
    generation.current.value++
    audio.current?.pause()
    audio.current = null
    ducked.current = false
    browserSpeaking.current = false
    window.speechSynthesis?.cancel()
    window.speechSynthesis?.resume?.()
    done?.()
  }
  async function speak(
    text: string,
    settings: SpeechSettings,
    onFinished?: () => void,
    options: SpeechPlaybackOptions = {},
  ) {
    stop()
    text = conciseSpeech(text, options.detailed)
    const d = { id: crypto.randomUUID(), started: false, done: false }
    delivery.current = d
    const allowed = () => options.offer?.profitable !== false && options.isCurrent?.() !== false
    const started = () => {
      if (!allowed()) {
        emit('Устаревшая озвучка отклонена.', {
          event: 'stale_announcement',
          utterance_id: d.id,
          order_id: options.offer?.orderId,
          phase: 'output',
        })
        stop()
        return
      }
      if (!d.started) {
        d.started = true
        emit('Начало озвучки.', {
          ...deliveryDetails(d.id, text, options.offer, options.detailed),
          order_id: options.offer?.orderId ?? options.orderId,
          generation: options.offer?.generation ?? options.generation,
          order_available: options.offer || options.orderId ? options.isCurrent?.() : undefined,
          playback_start_perf_ms: performance.now(),
        })
      }
    }
    narration.current = { text, endedAt: Infinity }
    let completed = false
    const finish = () => {
      if (completed) return
      completed = true
      if (d.started && !d.done) {
        d.done = true
        emit('Озвучка завершена.', { event: 'speech_finished', utterance_id: d.id })
      }
      narration.current.endedAt = performance.now()
      if (completion.current === finish) {
        completion.current = null
        if (mounted.current) setSpeaking(false)
      }
      browserSpeaking.current = false
      onFinished?.()
    }
    completion.current = finish
    if (mounted.current) setSpeaking(true)
    const token = generation.current.value,
      start = performance.now()
    setError('')
    if (!text.trim() || !allowed()) {
      finish()
      return
    }
    emit('Запрос озвучки.', {
      event: 'speech_requested',
      utterance_id: d.id,
      order_id: options.offer?.orderId,
      requested_text: text,
    })
    if (settings.provider === 'browser') {
      if (!('speechSynthesis' in window)) {
        setError('В браузере нет синтеза речи')
        finish()
        return
      }
      browserSpeaking.current = true
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.lang = 'ru-RU'
      utterance.rate = speechRate(settings.rate)
      utterance.onstart = () => {
        if (token === generation.current.value) {
          started()
          setLatency(Math.round(performance.now() - start))
        }
      }
      utterance.onend = finish
      utterance.onerror = () => {
        if (token === generation.current.value) interrupt('playback_error')
        if (token === generation.current.value) setError('Не удалось озвучить текст браузером')
        finish()
      }
      try {
        window.speechSynthesis.speak(utterance)
      } catch {
        setError('Не удалось озвучить текст браузером')
        finish()
      }
      return
    }
    try {
      const url = await prepare(text, settings.model)
      if (token !== generation.current.value || !mounted.current) return
      if (!allowed()) {
        emit('Устаревшая озвучка отклонена.', {
          event: 'stale_announcement',
          phase: 'before_playback',
          utterance_id: d.id,
          order_id: options.offer?.orderId,
          order_available: false,
        })
        finish()
        return
      }
      const player = new Audio(url)
      player.playbackRate = speechRate(settings.rate)
      player.preservesPitch = true
      player.volume = ducked.current ? 0.2 : 1
      audio.current = player
      player.onplaying = () => {
        if (token === generation.current.value) {
          started()
          setLatency(Math.round(performance.now() - start))
        }
      }
      player.onended = finish
      player.onerror = () => {
        if (token === generation.current.value) interrupt('playback_error')
        if (token === generation.current.value) setError('Не удалось воспроизвести аудио')
        finish()
      }
      if (!held.current) await player.play()
    } catch (err) {
      if (token === generation.current.value) interrupt('playback_error')
      if (token === generation.current.value && mounted.current)
        setError(err instanceof Error ? err.message : 'Не удалось воспроизвести аудио')
      finish()
    }
  }
  function pause() {
    interrupt('speech_detected')
    held.current = true
    audio.current?.pause()
    if (browserSpeaking.current) window.speechSynthesis?.pause?.()
  }
  async function resume() {
    held.current = false
    const token = generation.current.value
    if (browserSpeaking.current) window.speechSynthesis?.resume?.()
    try {
      await audio.current?.play()
    } catch {
      if (token === generation.current.value && mounted.current) {
        setError('Не удалось возобновить озвучку')
        stop()
      }
    }
  }
  function duck(enabled: boolean) {
    ducked.current = enabled
    if (audio.current) audio.current.volume = enabled ? 0.2 : 1
    // Browsers do not reliably apply mid-utterance volume changes; pause/resume system TTS.
    if (browserSpeaking.current) {
      if (enabled) window.speechSynthesis?.pause?.()
      else window.speechSynthesis?.resume?.()
    }
  }
  function cancelPrewarm() {
    warmGeneration.current++
  }
  async function prewarm(texts: string[], settings: SpeechSettings) {
    const warmToken = ++warmGeneration.current
    setError('')
    try {
      for (const text of [...new Set(texts)].filter(Boolean)) {
        if (!mounted.current || warmToken !== warmGeneration.current) return
        await prepare(text, settings.model)
      }
    } catch (err) {
      if (mounted.current && warmToken === warmGeneration.current && !abort.current.signal.aborted)
        setError(err instanceof Error ? err.message : 'Не удалось подготовить озвучку')
    }
  }
  function isAssistantTranscript(text: string) {
    if (performance.now() - narration.current.endedAt > 3000) return false
    const input = normalizeSpeechEcho(text),
      output = normalizeSpeechEcho(narration.current.text)
    return Boolean(input && output && (output.includes(input) || input.includes(output)))
  }
  return {
    isAssistantTranscript,
    error,
    latency,
    preparing,
    speaking,
    speak,
    stop,
    pause,
    resume,
    duck,
    prewarm,
    cancelPrewarm,
  }
}
