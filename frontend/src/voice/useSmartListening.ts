import { useLayoutEffect, useRef, useState } from 'react'
import type { useRecognition } from './useRecognition'
export const SMART_LISTEN_MS = 15000
// A session belongs to a single automatic offer. Renders/ticks must not extend it.
export function useSmartListening({
  session,
  recognition,
  stopSpeech,
  announce,
  onCommand,
  onTimeout,
  bargeIn = false,
  duckSpeech = true,
  echoCancellation = true,
  duck,
  waitForDecision = false,
}: {
  waitForDecision?: boolean
  bargeIn?: boolean
  duckSpeech?: boolean
  echoCancellation?: boolean
  duck?: (enabled: boolean) => void
  session: string | null
  recognition: ReturnType<typeof useRecognition>
  announce: (onFinished: () => void) => void
  stopSpeech: () => void
  onCommand: (text: string) => boolean
  onTimeout: () => void
}) {
  const [phase, setPhase] = useState<'announcing' | 'listening' | 'simultaneous'>('announcing')
  const latest = useRef({ session, recognition, stopSpeech, announce, onCommand, onTimeout, duck })
  useLayoutEffect(() => {
    latest.current = { session, recognition, stopSpeech, announce, onCommand, onTimeout, duck }
  })
  useLayoutEffect(() => {
    if (!session) return
    const handlers = latest.current
    let live = true,
      finished = false,
      speechDone = false,
      restore: ReturnType<typeof setTimeout> | undefined,
      retry: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      live = false
      clearTimeout(retry)
      clearTimeout(restore)
      handlers.duck?.(false)
      latest.current.recognition.stop()
      latest.current.stopSpeech()
    }
    function listen() {
      if (!live || finished || latest.current.session !== session) return
      setPhase(bargeIn && !speechDone ? 'simultaneous' : 'listening')
      latest.current.recognition.start(
        (text) => {
          if (!live || finished || latest.current.session !== session) return
          if (handlers.onCommand(text)) {
            finished = true
            clearTimeout(retry)
            latest.current.recognition.stop()
            latest.current.stopSpeech()
            clearTimeout(restore)
            handlers.duck?.(false)
          }
        },
        {
          processedInput: bargeIn && echoCancellation,
          quietSilence: true,
          onInterim: () => {
            if (!live || finished || speechDone || !bargeIn || !duckSpeech) return
            handlers.duck?.(true)
            clearTimeout(restore)
            restore = setTimeout(() => handlers.duck?.(false), 1200)
          },
          onEnd: (reason) => {
            if (!live || finished || latest.current.session !== session) return
            // Retry silence/end only; permission, capture and network failures need user action.
            if (reason === 'end' || reason === 'no-speech') retry = setTimeout(listen, 300)
            else finished = true
          },
        },
      )
    }
    latest.current.recognition.stop()
    latest.current.stopSpeech()
    // Wait for audio's actual end, not the resolution of Audio.play().
    retry = setTimeout(() => {
      if (!live) return
      setPhase(bargeIn ? 'simultaneous' : 'announcing')
      if (bargeIn) listen()
      handlers.announce(() => {
        if (!live || finished || latest.current.session !== session) return
        speechDone = true
        clearTimeout(restore)
        handlers.duck?.(false)
        if (bargeIn) setPhase('listening')
        else retry = setTimeout(listen, 250)
      })
    }, 0)
    const deadline = waitForDecision
      ? undefined
      : setTimeout(() => {
          if (!live) return
          stop()
          handlers.onTimeout()
        }, SMART_LISTEN_MS)
    const hide = () => {
      if (live && document.hidden) {
        stop()
        handlers.onTimeout()
      }
    }
    document.addEventListener('visibilitychange', hide)
    if (document.hidden) hide()
    return () => {
      stop()
      clearTimeout(deadline)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [session, bargeIn, duckSpeech, echoCancellation, waitForDecision])
  return session ? phase : 'idle'
}
