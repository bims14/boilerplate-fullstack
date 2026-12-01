import { useLayoutEffect, useRef, useState } from 'react'
import { appendCommandFragment, completeSpokenCommand, COMMAND_SETTLE_MS } from './commandFragments'
import type { RecognitionInput } from './useRecognition'
export interface FeedBinding {
  generation: number
  orderId?: string
  feedIds: string[]
}
export const WAKE_START_MS = 5000
export const FOLLOW_UP_MS = 8000
export const MAX_COMMAND_MS = 60000
export const INCOMPLETE_PAUSE_MS = 1400
export type WakeStage = 'waiting' | 'speaking' | 'processing' | 'responding' | 'followup'
export function splitWakeWord(text: string): string | null {
  const match = text.toLowerCase().match(/(?:^|\s)дима(?:[\s,.:!?]+|$)/)
  if (!match) return null
  return text.slice(match.index! + match[0].length).trim()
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
  pauseSpeech,
  resumeSpeech,
  isAssistantSpeech,
  responding = false,
  fastCommands = false,
}: {
  onWake?: (transcript: string) => void
  onFragment?: (transcript: string, draft: string) => void
  onIncomplete?: (draft: string) => void
  pauseSpeech?: () => void
  resumeSpeech?: () => void
  isAssistantSpeech?: (text: string) => boolean
  responding?: boolean
  fastCommands?: boolean
  enabled: boolean
  generation: number
  recognition: RecognitionInput
  getBinding: () => FeedBinding
  onCommand: (text: string, context: FeedBinding) => FeedBinding | void | Promise<FeedBinding | void>
  stopSpeech: () => void
  echoCancellation: boolean
}) {
  const [phase, setPhase] = useState<'keyword' | 'command' | 'error' | 'off'>('off')
  const [stage, setStage] = useState<WakeStage>('waiting')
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
    pauseSpeech,
    resumeSpeech,
    isAssistantSpeech,
    responding,
    fastCommands,
  })
  const responseChanged = useRef<((speaking: boolean) => void) | null>(null)
  const manual = useRef<{ begin: () => void; cancel: () => void } | null>(null)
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
      pauseSpeech,
      resumeSpeech,
      isAssistantSpeech,
      responding,
      fastCommands,
    }
  })
  useLayoutEffect(() => {
    if (!enabled) return
    let live = true,
      fatal = false,
      context: FeedBinding | null = null,
      inputEpoch = 0,
      buffer = ''
    let issuing = false,
      commandStarted = false,
      speechActive = false,
      following = false
    let retry: ReturnType<typeof setTimeout> | undefined,
      idle: ReturnType<typeof setTimeout> | undefined,
      maximum: ReturnType<typeof setTimeout> | undefined,
      countdown: ReturnType<typeof setInterval> | undefined,
      finalize: ReturnType<typeof setTimeout> | undefined
    const valid = () =>
      live && latest.current.enabled && latest.current.generation === generation && !document.hidden
    const clearIdle = () => {
      clearTimeout(idle)
      clearInterval(countdown)
      setRemaining(0)
    }
    function finishWindow(report = true) {
      if (report && buffer) latest.current.onIncomplete?.(buffer)
      clearIdle()
      clearTimeout(maximum)
      clearTimeout(finalize)
      buffer = ''
      context = null
      commandStarted = false
      speechActive = false
      following = false
      setDraft('')
      setPhase('keyword')
      setStage('waiting')
      latest.current.resumeSpeech?.()
    }
    function wait(ms: number, nextStage: WakeStage) {
      clearIdle()
      setStage(nextStage)
      const expires = Date.now() + ms
      setRemaining(Math.ceil(ms / 1000))
      countdown = setInterval(() => setRemaining(Math.max(0, Math.ceil((expires - Date.now()) / 1000))), 250)
      idle = setTimeout(() => {
        if (valid()) finishWindow()
      }, ms)
    }
    manual.current = {
      begin: () => {
        if (!valid() || issuing || fatal) return
        finishWindow(false)
        context = latest.current.getBinding()
        latest.current.stopSpeech()
        setPhase('command')
        wait(WAKE_START_MS, 'waiting')
      },
      cancel: () => {
        if (!valid()) return
        issuing = false
        finishWindow(false)
        latest.current.stopSpeech()
      },
    }
    function beginSpeech() {
      if (!valid() || issuing) return
      latest.current.pauseSpeech?.()
      speechActive = true
      if (!context) return
      clearIdle()
      clearTimeout(finalize)
      setStage('speaking')
      if (!commandStarted) {
        commandStarted = true
        maximum = setTimeout(() => {
          if (valid()) finishWindow()
        }, MAX_COMMAND_MS)
      }
    }
    function stop() {
      inputEpoch++
      clearTimeout(retry)
      clearIdle()
      clearTimeout(maximum)
      clearTimeout(finalize)
      buffer = ''
      context = null
      commandStarted = false
      speechActive = false
      following = false
      issuing = false
      latest.current.recognition.stop()
    }
    function followUp() {
      if (!valid() || !context) return
      commandStarted = false
      clearTimeout(maximum)
      if (latest.current.responding) {
        clearIdle()
        setStage('responding')
      } else wait(FOLLOW_UP_MS, 'followup')
    }
    function flushCommand() {
      if (!valid() || !context || !buffer || issuing || !completeSpokenCommand(buffer)) return
      const captured = context,
        command = buffer,
        epoch = inputEpoch
      buffer = ''
      setDraft('')
      clearIdle()
      clearTimeout(finalize)
      clearTimeout(maximum)
      issuing = true
      following = true
      setStage('processing')
      latest.current.stopSpeech()
      // Start the action immediately; only the follow-up window awaits its response.
      try {
        const result = latest.current.onCommand(command, captured)
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          void Promise.resolve(result)
            .then((updated) => {
              if (!valid() || epoch !== inputEpoch || context !== captured) return
              context = updated ?? captured
              issuing = false
              followUp()
            })
            .catch(() => {
              if (valid() && epoch === inputEpoch && context === captured) {
                issuing = false
                finishWindow(false)
              }
            })
        } else {
          context = (result as FeedBinding | undefined) ?? captured
          issuing = false
          followUp()
        }
      } catch {
        issuing = false
        finishWindow(false)
      }
    }
    responseChanged.current = (speaking) => {
      if (!valid() || !context || !following || commandStarted || issuing || speechActive) return
      if (speaking) {
        clearIdle()
        setStage('responding')
      } else followUp()
    }
    function listen() {
      if (!valid() || fatal) return
      const epoch = ++inputEpoch
      latest.current.recognition.start(
        (text) => {
          if (!valid() || epoch !== inputEpoch || issuing) return
          speechActive = false
          if (latest.current.isAssistantSpeech?.(text)) {
            latest.current.resumeSpeech?.()
            if (context) followUp()
            return
          }
          const remainder = splitWakeWord(text)
          if (remainder !== null) {
            latest.current.onWake?.(text)
            context = latest.current.getBinding()
            buffer = ''
            setDraft('')
            clearTimeout(finalize)
            clearTimeout(maximum)
            commandStarted = false
            following = false
            latest.current.stopSpeech()
            setPhase('command')
            wait(WAKE_START_MS, 'waiting')
            text = remainder
          }
          if (!context || !text.trim()) {
            latest.current.resumeSpeech?.()
            return
          }
          clearIdle()
          if (!commandStarted) {
            commandStarted = true
            maximum = setTimeout(() => {
              if (valid()) finishWindow()
            }, MAX_COMMAND_MS)
          }
          buffer = appendCommandFragment(buffer, text)
          setDraft(buffer)
          latest.current.onFragment?.(text, buffer)
          clearTimeout(finalize)
          const intent = completeSpokenCommand(buffer)
          if (intent && (latest.current.recognition.endpointed || intent.orderIndex !== undefined))
            flushCommand()
          else if (intent) finalize = setTimeout(flushCommand, COMMAND_SETTLE_MS)
          else wait(INCOMPLETE_PAUSE_MS, 'waiting')
        },
        {
          processedInput: echoCancellation,
          quietSilence: true,
          continuous: true,
          endpointMode: () => (latest.current.fastCommands ? 'fast' : 'conversation'),
          onSpeechStart: beginSpeech,
          onSpeechEnd: () => {
            if (!valid() || epoch !== inputEpoch) return
            speechActive = false
            if (context) {
              clearIdle()
              clearTimeout(maximum)
              commandStarted = false
              setStage('processing')
            }
          },
          onMisfire: () => {
            if (!valid() || epoch !== inputEpoch) return
            speechActive = false
            latest.current.resumeSpeech?.()
            if (context && !buffer) {
              clearTimeout(maximum)
              commandStarted = false
              wait(WAKE_START_MS, 'waiting')
            }
          },
          onInterim: (partial) => {
            if (!valid() || epoch !== inputEpoch || !context) return
            beginSpeech()
            setDraft(appendCommandFragment(buffer, partial))
          },
          onEnd: (reason) => {
            if (!valid() || epoch !== inputEpoch) return
            if (reason === 'end' || reason === 'no-speech') retry = setTimeout(listen, 300)
            else {
              fatal = true
              stop()
              setDraft('')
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
      manual.current = null
      responseChanged.current = null
      stop()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [enabled, generation, echoCancellation])
  useLayoutEffect(() => {
    responseChanged.current?.(responding)
  }, [responding])
  return {
    begin: () => manual.current?.begin(),
    cancel: () => manual.current?.cancel(),
    phase: enabled ? phase : 'off',
    stage,
    remaining: enabled && phase === 'command' ? remaining : 0,
    draft: enabled && phase === 'command' ? draft : '',
  }
}
