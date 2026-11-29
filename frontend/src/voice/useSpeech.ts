import { useEffect, useRef, useState } from 'react'
import { speechRate, type SpeechSettings } from './speech'
const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')
export function useSpeech() {
  const cache = useRef(new Map<string, string>()),
    pending = useRef(new Map<string, Promise<string>>()),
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
  async function prepare(text: string): Promise<string> {
    const ready = cache.current.get(text)
    if (ready) return ready
    const existing = pending.current.get(text)
    if (existing) return existing
    if (mounted.current) setPreparing((n) => n + 1)
    const request = (async () => {
      const response = await fetch(base + '/api/v1/simulation/speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: AbortSignal.any([abort.current.signal, AbortSignal.timeout(18000)]),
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
      const url = URL.createObjectURL(await response.blob())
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
      cache.current.set(text, url)
      return url
    })()
    pending.current.set(text, request)
    try {
      return await request
    } finally {
      if (pending.current.get(text) === request) pending.current.delete(text)
      if (mounted.current) setPreparing((n) => n - 1)
    }
  }
  function stop() {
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
  async function speak(text: string, settings: SpeechSettings, onFinished?: () => void) {
    stop()
    let completed = false
    const finish = () => {
      if (completed) return
      completed = true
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
    if (!text.trim()) {
      finish()
      return
    }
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
        if (token === generation.current.value) setLatency(Math.round(performance.now() - start))
      }
      utterance.onend = finish
      utterance.onerror = () => {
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
      const url = await prepare(text)
      if (token !== generation.current.value || !mounted.current) return
      const player = new Audio(url)
      player.playbackRate = speechRate(settings.rate)
      player.preservesPitch = true
      player.volume = ducked.current ? 0.2 : 1
      audio.current = player
      player.onplaying = () => {
        if (token === generation.current.value) setLatency(Math.round(performance.now() - start))
      }
      player.onended = finish
      player.onerror = () => {
        if (token === generation.current.value) setError('Не удалось воспроизвести аудио')
        finish()
      }
      await player.play()
    } catch (err) {
      if (token === generation.current.value && mounted.current)
        setError(err instanceof Error ? err.message : 'Не удалось воспроизвести аудио')
      finish()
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
  async function prewarm(texts: string[]) {
    const warmToken = ++warmGeneration.current
    setError('')
    try {
      for (const text of [...new Set(texts)].filter(Boolean)) {
        if (!mounted.current || warmToken !== warmGeneration.current) return
        await prepare(text)
      }
    } catch (err) {
      if (mounted.current && warmToken === warmGeneration.current && !abort.current.signal.aborted)
        setError(err instanceof Error ? err.message : 'Не удалось подготовить озвучку')
    }
  }
  return { error, latency, preparing, speaking, speak, stop, duck, prewarm, cancelPrewarm }
}
