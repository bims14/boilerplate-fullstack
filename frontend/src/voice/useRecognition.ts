import { useEffect, useRef, useState } from 'react'
export interface RecognitionResult {
  isFinal: boolean
  0: { transcript: string }
}
export interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onstart: (() => void) | null
  onend: (() => void) | null
  onerror: ((event: { error: string }) => void) | null
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null
  start(): void
  stop(): void
  abort(): void
}
export type RecognitionConstructor = new () => Recognition
export function recognitionConstructor(): RecognitionConstructor | undefined {
  const w = window as unknown as {
    SpeechRecognition?: RecognitionConstructor
    webkitSpeechRecognition?: RecognitionConstructor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
}
export function useRecognition() {
  const [status, setStatus] = useState<'idle' | 'requesting' | 'listening'>('idle'),
    [error, setError] = useState(''),
    [interim, setInterim] = useState('')
  const current = useRef<Recognition | null>(null)
  useEffect(
    () => () => {
      const r = current.current
      if (r) {
        r.onresult = null
        r.onerror = null
        r.onend = null
        r.onstart = null
        r.abort()
        current.current = null
      }
    },
    [],
  )
  function stop() {
    const r = current.current
    current.current = null
    if (r) {
      r.onresult = null
      r.onstart = null
      r.onend = null
      r.onerror = null
      r.abort()
    }
    setStatus('idle')
    setInterim('')
  }
  function start(onFinal: (text: string) => void) {
    if (current.current) return
    const Constructor = recognitionConstructor()
    if (!Constructor) {
      setError('Этот браузер не поддерживает распознавание речи. Команды можно вводить текстом.')
      return
    }
    const r = new Constructor()
    current.current = r
    r.lang = 'ru-RU'
    r.continuous = false
    r.interimResults = true
    r.maxAlternatives = 1
    setStatus('requesting')
    setError('')
    setInterim('')
    let delivered = false
    r.onstart = () => {
      if (current.current === r) setStatus('listening')
    }
    r.onend = () => {
      if (current.current === r) {
        current.current = null
        setStatus('idle')
        setInterim('')
      }
    }
    r.onerror = (event) => {
      if (current.current !== r) return
      const messages: Record<string, string> = {
        'not-allowed': 'Доступ к микрофону запрещён. Разрешите его в настройках браузера.',
        'service-not-allowed': 'Сервис распознавания недоступен в этом браузере.',
        'audio-capture': 'Микрофон не найден. Проверьте подключение.',
        'no-speech': 'Речь не обнаружена. Попробуйте ещё раз.',
        network: 'Сервис распознавания недоступен. Проверьте сеть.',
      }
      setError(messages[event.error] ?? 'Не удалось распознать речь. Повторите или введите команду текстом.')
      current.current = null
      setStatus('idle')
      setInterim('')
      r.onresult = null
      r.abort()
    }
    r.onresult = (event) => {
      if (current.current !== r || delivered) return
      let partial = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        if (result.isFinal && result[0].transcript.trim()) {
          delivered = true
          const text = result[0].transcript.trim()
          setInterim('')
          r.stop()
          onFinal(text)
          return
        }
        partial += result[0].transcript
      }
      setInterim(partial)
    }
    try {
      r.start()
    } catch {
      current.current = null
      setStatus('idle')
      setError('Не удалось включить микрофон. Попробуйте ещё раз.')
    }
  }
  return { supported: !!recognitionConstructor(), status, error, interim, start, stop }
}
