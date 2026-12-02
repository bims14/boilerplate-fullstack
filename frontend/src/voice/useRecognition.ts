import { useEffect, useRef, useState } from 'react'
export interface RecognitionOptions {
  onEnd: (reason: string) => void
  onInterim?: (text: string) => void
  onSpeechStart?: () => void
  onSpeechEnd?: () => void
  onBrowserSpeechEnd?: () => void
  onMisfire?: () => void
  processedInput?: boolean
  quietSilence?: boolean
  continuous?: boolean
  endpointMode?: () => 'fast' | 'conversation'
}
export interface RecognitionInput {
  supported: boolean
  status: 'idle' | 'requesting' | 'listening'
  error: string
  interim: string
  endpointed?: boolean
  start: (onFinal: (text: string) => void, options?: RecognitionOptions) => void
  stop: () => void
}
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
  onspeechend?: (() => void) | null
  start(track?: MediaStreamTrack): void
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
  const current = useRef<Recognition | null>(null),
    stream = useRef<MediaStream | null>(null)
  function releaseStream() {
    const media = stream.current
    stream.current = null
    media?.getTracks().forEach((track) => track.stop())
  }
  useEffect(
    () => () => {
      releaseStream()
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
    releaseStream()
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
  function start(onFinal: (text: string) => void, options?: RecognitionOptions) {
    if (current.current) return
    const Constructor = recognitionConstructor()
    if (!Constructor) {
      setError('Этот браузер не поддерживает распознавание речи. Команды можно вводить текстом.')
      return
    }
    const r = new Constructor()
    current.current = r
    r.lang = 'ru-RU'
    r.continuous = Boolean(options?.continuous)
    r.interimResults = true
    r.maxAlternatives = 1
    setStatus('requesting')
    setError('')
    setInterim('')
    let delivered = false
    const finalResults = new Set<number>()
    r.onstart = () => {
      if (current.current === r) setStatus('listening')
    }
    if (options?.onBrowserSpeechEnd) {
      r.onspeechend = () => {
        if (current.current === r) options.onBrowserSpeechEnd?.()
      }
    }
    r.onend = () => {
      if (current.current === r) {
        current.current = null
        releaseStream()
        setStatus('idle')
        setInterim('')
        options?.onEnd('end')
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
      setError(
        event.error === 'no-speech' && options?.quietSilence
          ? ''
          : (messages[event.error] ?? 'Не удалось распознать речь. Повторите или введите команду текстом.'),
      )
      current.current = null
      releaseStream()
      setStatus('idle')
      setInterim('')
      r.onresult = null
      r.onend = null
      r.abort()
      options?.onEnd(event.error)
    }
    r.onresult = (event) => {
      if (current.current !== r || delivered) return
      let partial = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (current.current !== r) return
        const result = event.results[i]
        if (result.isFinal) {
          if (finalResults.has(i) || !result[0].transcript.trim()) continue
          finalResults.add(i)
          const text = result[0].transcript.trim()
          setInterim('')
          if (!options?.continuous) {
            delivered = true
            r.stop()
            onFinal(text)
            return
          }
          onFinal(text)
        } else partial += result[0].transcript
      }
      setInterim(partial)
      if (partial.trim()) options?.onInterim?.(partial.trim())
    }
    const failStart = (message: string, reason: string) => {
      if (current.current !== r) return
      current.current = null
      releaseStream()
      r.onresult = null
      r.onend = null
      r.onerror = null
      r.abort()
      setStatus('idle')
      setError(message)
      options?.onEnd(reason)
    }
    if (options?.processedInput) {
      if (!navigator.mediaDevices?.getUserMedia) {
        failStart(
          'Обработанный аудиовход недоступен. Выберите последовательный режим или отключите эхоподавление для гарнитуры.',
          'unsupported-input',
        )
        return
      }
      void navigator.mediaDevices
        .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        .then((media) => {
          if (current.current !== r) {
            media.getTracks().forEach((track) => track.stop())
            return
          }
          stream.current = media
          try {
            r.start(media.getAudioTracks()[0])
          } catch {
            failStart(
              'Браузер не поддерживает распознавание обработанного аудио. Выберите последовательный режим или отключите эхоподавление для гарнитуры.',
              'unsupported-input',
            )
          }
        })
        .catch((err: unknown) => {
          failStart(
            err instanceof DOMException && err.name === 'NotAllowedError'
              ? 'Доступ к микрофону запрещён. Разрешите его в настройках браузера.'
              : 'Не удалось получить звук микрофона.',
            'audio-capture',
          )
        })
    } else {
      try {
        r.start()
      } catch {
        failStart('Не удалось включить микрофон. Попробуйте ещё раз.', 'start-failed')
      }
    }
  }
  return { supported: !!recognitionConstructor(), status, error, interim, start, stop }
}
