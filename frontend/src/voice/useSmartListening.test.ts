import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SMART_LISTEN_MS, useSmartListening } from './useSmartListening'
import type { useRecognition } from './useRecognition'
let final: (text: string) => void
let end: (reason: string) => void
function setup(session: string | null = '0:order-1', announce = vi.fn((done: () => void) => done())) {
  const start = vi.fn((callback: typeof final, options?: { onEnd: typeof end }) => {
    final = callback
    end = options!.onEnd
  })
  const recognition = {
    start,
    stop: vi.fn(),
    supported: true,
    status: 'idle',
    error: '',
    interim: '',
  } as ReturnType<typeof useRecognition>
  const stopSpeech = vi.fn(),
    onCommand = vi.fn((text: string) => text === 'бери'),
    onTimeout = vi.fn()
  const props = { session, recognition, stopSpeech, announce, onCommand, onTimeout }
  return { ...props, ...renderHook((p: typeof props) => useSmartListening(p), { initialProps: props }) }
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
it('starts only for a smart offer and ignores transcripts after close', () => {
  const s = setup(null)
  act(() => vi.advanceTimersByTime(1000))
  expect(s.recognition.start).not.toHaveBeenCalled()
  s.rerender({
    session: '0:order-1',
    recognition: s.recognition,
    stopSpeech: s.stopSpeech,
    announce: s.announce,
    onCommand: s.onCommand,
    onTimeout: s.onTimeout,
  })
  act(() => vi.advanceTimersByTime(250))
  expect(s.recognition.start).toHaveBeenCalledOnce()
  expect(s.stopSpeech).toHaveBeenCalledOnce()
  const oldFinal = final
  s.rerender({
    session: null,
    recognition: s.recognition,
    stopSpeech: s.stopSpeech,
    announce: s.announce,
    onCommand: s.onCommand,
    onTimeout: s.onTimeout,
  })
  act(() => oldFinal('бери'))
  expect(s.onCommand).not.toHaveBeenCalled()
  expect(s.recognition.stop).toHaveBeenCalledTimes(2)
})
it('retries silence within the deadline without extending it on rerender', () => {
  const s = setup()
  act(() => vi.advanceTimersByTime(250))
  act(() => end('no-speech'))
  act(() => vi.advanceTimersByTime(300))
  expect(s.recognition.start).toHaveBeenCalledTimes(2)
  s.rerender({
    session: s.session,
    recognition: s.recognition,
    stopSpeech: s.stopSpeech,
    announce: s.announce,
    onCommand: s.onCommand,
    onTimeout: s.onTimeout,
  })
  act(() => vi.advanceTimersByTime(SMART_LISTEN_MS - 550))
  expect(s.onTimeout).toHaveBeenCalledOnce()
  act(() => end('end'))
  act(() => vi.advanceTimersByTime(1000))
  expect(s.recognition.start).toHaveBeenCalledTimes(2)
})
it('handles an answer once and never retries permission errors', () => {
  const s = setup()
  act(() => vi.advanceTimersByTime(250))
  act(() => {
    final('бери')
    final('бери')
    end('end')
  })
  expect(s.onCommand).toHaveBeenCalledOnce()
  act(() => vi.advanceTimersByTime(1000))
  expect(s.recognition.start).toHaveBeenCalledOnce()
  s.unmount()
  const denied = setup()
  act(() => vi.advanceTimersByTime(250))
  act(() => end('not-allowed'))
  act(() => vi.advanceTimersByTime(1000))
  expect(denied.recognition.start).toHaveBeenCalledOnce()
})
it('stops and dismisses when the tab becomes hidden', () => {
  const s = setup()
  act(() => vi.advanceTimersByTime(250))
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(s.onTimeout).toHaveBeenCalledOnce()
  act(() => final('бери'))
  expect(s.onCommand).not.toHaveBeenCalled()
  s.unmount()
  hidden.mockRestore()
})

it('announces first and opens the microphone only after audio ends; a closed offer cannot resume', () => {
  let done!: () => void
  const s = setup(
    '0:order-1',
    vi.fn((callback: () => void) => {
      done = callback
    }),
  )
  act(() => vi.advanceTimersByTime(4000))
  expect(s.announce).toHaveBeenCalledOnce()
  expect(s.recognition.start).not.toHaveBeenCalled()
  act(() => done())
  act(() => vi.advanceTimersByTime(250))
  expect(s.recognition.start).toHaveBeenCalledOnce()
  s.unmount()
  const closed = setup(
    '0:order-2',
    vi.fn((callback: () => void) => {
      done = callback
    }),
  )
  act(() => vi.advanceTimersByTime(1000))
  closed.unmount()
  act(() => {
    done()
    vi.advanceTimersByTime(500)
  })
  expect(closed.recognition.start).not.toHaveBeenCalled()
})
it('listens during the announcement, ducks on interim speech and cancels audio on a final command', () => {
  let answer!: (text: string) => void
  let interim!: (text: string) => void
  const start = vi.fn((callback: typeof answer, options?: { onInterim?: typeof interim }) => {
    answer = callback
    interim = options!.onInterim!
  })
  const recognition = {
    start,
    stop: vi.fn(),
    supported: true,
    status: 'idle',
    error: '',
    interim: '',
  } as ReturnType<typeof useRecognition>
  const duck = vi.fn(),
    stopSpeech = vi.fn(),
    onCommand = vi.fn(() => true)
  const announce = vi.fn() // Audio remains playing until interrupted.
  const { unmount } = renderHook(() =>
    useSmartListening({
      session: 'offer-1',
      recognition,
      announce,
      stopSpeech,
      duck,
      bargeIn: true,
      duckSpeech: true,
      onCommand,
      onTimeout: vi.fn(),
    }),
  )
  act(() => vi.advanceTimersByTime(1))
  expect(start).toHaveBeenCalledOnce()
  expect(announce).toHaveBeenCalledOnce()
  expect(start.mock.calls[0][1]).toMatchObject({ processedInput: true })
  act(() => interim('бери'))
  expect(duck).toHaveBeenLastCalledWith(true)
  act(() => vi.advanceTimersByTime(1200))
  expect(duck).toHaveBeenLastCalledWith(false)
  const stopped = stopSpeech.mock.calls.length
  act(() => answer('бери'))
  expect(onCommand).toHaveBeenCalledWith('бери')
  expect(stopSpeech.mock.calls.length).toBeGreaterThan(stopped)
  act(() => answer('бери'))
  expect(onCommand).toHaveBeenCalledOnce()
  unmount()
})

it('keeps a recommendation listening beyond the popup timeout without repeating its announcement', () => {
  let callback: ((text: string) => void) | undefined
  const announce = vi.fn((done: () => void) => done()),
    onTimeout = vi.fn(),
    onCommand = vi.fn(() => true)
  const recognition = {
    supported: true,
    status: 'idle',
    error: '',
    interim: '',
    start: vi.fn((f: (text: string) => void) => {
      callback = f
    }),
    stop: vi.fn(),
  } as ReturnType<typeof useRecognition>
  const s = renderHook(() =>
    useSmartListening({
      session: 'recommendation:1',
      recognition,
      announce,
      onCommand,
      onTimeout,
      stopSpeech: vi.fn(),
      waitForDecision: true,
    }),
  )
  act(() => vi.advanceTimersByTime(60000))
  expect(announce).toHaveBeenCalledOnce()
  expect(onTimeout).not.toHaveBeenCalled()
  act(() => callback?.('бери'))
  expect(onCommand).toHaveBeenCalledOnce()
  s.unmount()
})
