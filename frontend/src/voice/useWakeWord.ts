import { useLayoutEffect, useRef, useState } from 'react'
import { appendCommandFragment, completeSpokenCommand, COMMAND_SETTLE_MS } from './commandFragments'
import type { useRecognition } from './useRecognition'
export interface FeedBinding {
  generation: number
  orderId?: string
  feedIds: string[]
}
export const WAKE_COMMAND_MS = 10000
export function splitWakeWord(text: string): string | null {
  const match = text.toLowerCase().match(/(?:^|\s)эдик(?:[\s,.:!?]+|$)/)
  if (!match) return null
  const remainder = text.slice(match.index! + match[0].length).trim()
  return remainder
}
export function useWakeWord({
  enabled,
  generation,
  recognition,
  getBinding,
  onCommand,
  stopSpeech,
  echoCancellation,
  onWake,
  onFragment,
  onIncomplete,
}: {
  onWake?: (transcript: string) => void
  onFragment?: (transcript: string, draft: string) => void
  onIncomplete?: (draft: string) => void
  enabled: boolean
  generation: number
  recognition: ReturnType<typeof useRecognition>
  getBinding: () => FeedBinding
  onCommand: (text: string, context: FeedBinding) => FeedBinding | void
  stopSpeech: () => void
  echoCancellation: boolean
}) {
  const [phase, setPhase] = useState<'keyword' | 'command' | 'error' | 'off'>('off')
  const [remaining, setRemaining] = useState(0)
  const [draft, setDraft] = useState('')
  const latest = useRef({
    enabled,
    generation,
    recognition,
    getBinding,
    onCommand,
    stopSpeech,
    onWake,
    onFragment,
    onIncomplete,
  })
  useLayoutEffect(() => {
    latest.current = {
      enabled,
      generation,
      recognition,
      getBinding,
      onCommand,
      stopSpeech,
      onWake,
      onFragment,
      onIncomplete,
    }
  })
  useLayoutEffect(() => {
    if (!enabled) return
    let live = true,
      fatal = false,
      context: FeedBinding | null = null,
      inputEpoch = 0,
      buffer = ''
    let retry: ReturnType<typeof setTimeout> | undefined,
      deadline: ReturnType<typeof setTimeout> | undefined,
      countdown: ReturnType<typeof setInterval> | undefined,
      finalize: ReturnType<typeof setTimeout> | undefined
    const valid = () =>
      live && latest.current.enabled && latest.current.generation === generation && !document.hidden
    function stop() {
      inputEpoch++
      clearTimeout(retry)
      clearTimeout(deadline)
      clearInterval(countdown)
      clearTimeout(finalize)
      buffer = ''
      context = null
      latest.current.recognition.stop()
    }
    function flushCommand() {
      if (!valid() || !context || !buffer || !completeSpokenCommand(buffer)) return
      const captured = context,
        command = buffer
      buffer = ''
      setDraft('')
      clearTimeout(finalize)
      context = latest.current.onCommand(command, captured) ?? captured
    }
    function listen() {
      if (!valid() || fatal) return
      const epoch = ++inputEpoch
      latest.current.recognition.start(
        (text) => {
          if (!valid() || epoch !== inputEpoch) return
          const remainder = splitWakeWord(text)
          if (remainder !== null) {
            latest.current.onWake?.(text)
            context = latest.current.getBinding()
            buffer = ''
            setDraft('')
            clearTimeout(finalize)
            latest.current.stopSpeech()
            setPhase('command')
            setRemaining(WAKE_COMMAND_MS / 1000)
            clearTimeout(deadline)
            clearInterval(countdown)
            const expires = Date.now() + WAKE_COMMAND_MS
            countdown = setInterval(
              () => setRemaining(Math.max(0, Math.ceil((expires - Date.now()) / 1000))),
              250,
            )
            deadline = setTimeout(() => {
              if (buffer) latest.current.onIncomplete?.(buffer)
              clearTimeout(finalize)
              buffer = ''
              setDraft('')
              context = null
              clearInterval(countdown)
              setRemaining(0)
              setPhase('keyword')
            }, WAKE_COMMAND_MS)
            text = remainder
          }
          if (!context || !text.trim()) return
          buffer = appendCommandFragment(buffer, text)
          setDraft(buffer)
          latest.current.onFragment?.(text, buffer)
          clearTimeout(finalize)
          const intent = completeSpokenCommand(buffer)
          // An explicit order target is complete; otherwise briefly wait for a possible continuation.
          if (intent?.orderIndex !== undefined) flushCommand()
          else if (intent) finalize = setTimeout(flushCommand, COMMAND_SETTLE_MS)
        },
        {
          processedInput: echoCancellation,
          quietSilence: true,
          continuous: true,
          onInterim: (partial) => {
            if (!valid() || epoch !== inputEpoch || !context) return
            clearTimeout(finalize)
            setDraft(appendCommandFragment(buffer, partial))
          },
          onEnd: (reason) => {
            if (!valid() || epoch !== inputEpoch) return
            if (reason === 'end' || reason === 'no-speech') retry = setTimeout(listen, 300)
            else {
              fatal = true
              context = null
              clearTimeout(deadline)
              clearInterval(countdown)
              clearTimeout(finalize)
              buffer = ''
              setPhase('error')
            }
          },
        },
      )
    }
    stop()
    retry = setTimeout(() => {
      if (valid()) {
        setPhase('keyword')
        listen()
      }
    }, 0)
    const visibility = () => {
      stop()
      setPhase('off')
      if (!document.hidden && !fatal)
        retry = setTimeout(() => {
          setPhase('keyword')
          listen()
        }, 0)
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      live = false
      stop()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [enabled, generation, echoCancellation])
  return {
    phase: enabled ? phase : 'off',
    remaining: enabled && phase === 'command' ? remaining : 0,
    draft: enabled && phase === 'command' ? draft : '',
  }
}
