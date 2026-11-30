import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { splitWakeWord, useWakeWord, WAKE_START_MS } from './useWakeWord'
import type { RecognitionInput, RecognitionOptions } from './useRecognition'
function setup(enabled = true) {
  let final!: (text: string) => void, end!: (reason: string) => void
  let handlers: RecognitionOptions | undefined
  const recognition = {
    supported: true,
    status: 'idle',
    error: '',
    interim: '',
    stop: vi.fn(),
    start: vi.fn((callback: typeof final, options?: RecognitionOptions) => {
      final = callback
      end = options!.onEnd
      handlers = options
    }),
  } as RecognitionInput
  const getBinding = vi.fn(() => ({ generation: 0, orderId: 'a', feedIds: ['a', 'b'] }))
  const onCommand = vi.fn(),
    stopSpeech = vi.fn()
  const props = {
    enabled,
    generation: 0,
    recognition,
    getBinding,
    onCommand,
    stopSpeech,
    echoCancellation: false,
    responding: false,
    isAssistantSpeech: vi.fn(() => false),
    pauseSpeech: vi.fn(),
    resumeSpeech: vi.fn(),
  }
  return {
    ...props,
    props,
    final: (text: string) => final(text),
    end: (reason: string) => end(reason),
    speechStart: () => handlers?.onSpeechStart?.(),
    speechEnd: () => handlers?.onSpeechEnd?.(),
    ...renderHook((p: typeof props) => useWakeWord(p), { initialProps: props }),
  }
}
afterEach(() => vi.useRealTimers())
it('detects the whole code word and supports a command in the same utterance', () => {
  expect(splitWakeWord('Дима, выбери первый заказ')).toBe('выбери первый заказ')
  expect(splitWakeWord('ДИМА')).toBe('')
  expect(splitWakeWord('недима выбери')).toBeNull()
})
it('ignores commands before activation and captures the feed once at the wake word', () => {
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('ставь 300 на первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  act(() => s.end('end'))
  act(() => vi.advanceTimersByTime(300))
  act(() => s.final('дима'))
  expect(s.result.current.phase).toBe('command')
  s.getBinding.mockReturnValue({ generation: 0, orderId: 'b', feedIds: ['b', 'a'] })
  act(() => s.end('end'))
  act(() => vi.advanceTimersByTime(300))
  act(() => s.final('повысь на 50 рублей на первый заказ'))
  expect(s.onCommand).toHaveBeenCalledWith('повысь на 50 рублей на первый заказ', {
    generation: 0,
    orderId: 'a',
    feedIds: ['a', 'b'],
  })
  expect(s.result.current.phase).toBe('command')
  expect(s.result.current.remaining).toBeGreaterThan(0)
  s.unmount()
})
it('expires the command window and ignores results after disabling or hiding the page', () => {
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('дима'))
  act(() => vi.advanceTimersByTime(WAKE_START_MS))
  act(() => s.final('выбери первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  act(() => s.final('дима выбери первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  hidden.mockRestore()
  s.unmount()
  act(() => s.final('дима выбери первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
})
it('does not loop on permission errors', () => {
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.end('not-allowed'))
  act(() => vi.advanceTimersByTime(10000))
  expect(s.recognition.start).toHaveBeenCalledOnce()
  expect(s.result.current.phase).toBe('error')
  s.unmount()
})

it('starts a fresh eight-second follow-up window after each completed command', () => {
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('дима'))
  expect(s.result.current.remaining).toBe(5)
  act(() => vi.advanceTimersByTime(2000))
  act(() => s.final('выбери первый заказ'))
  expect(s.result.current.remaining).toBe(8)
  act(() => vi.advanceTimersByTime(7000))
  act(() => s.final('выбери второй заказ'))
  expect(s.onCommand).toHaveBeenCalledTimes(2)
  act(() => vi.advanceTimersByTime(7999))
  expect(s.result.current.phase).toBe('command')
  act(() => vi.advanceTimersByTime(1))
  expect(s.result.current.phase).toBe('keyword')
  act(() => s.final('выбери первый заказ'))
  expect(s.onCommand).toHaveBeenCalledTimes(2)
  s.unmount()
})

it('uses only Dima to activate, then accepts the truncated increase transcript', () => {
  expect(splitWakeWord('Повысь')).toBeNull()
  expect(splitWakeWord('повысь на 50 первый заказ')).toBeNull()
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('повысь на 50 первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  act(() => s.final('на 50 руб первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  act(() => s.final('дима'))
  act(() => s.final('на 50 руб первый заказ'))
  expect(s.onCommand).toHaveBeenCalledWith(
    'на 50 руб первый заказ',
    expect.objectContaining({ orderId: 'a' }),
  )
  expect(s.result.current.phase).toBe('command')
  s.unmount()
})

it('assembles fragmented increases without executing incomplete fragments from the uploaded log', () => {
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('Дима Повысь'))
  act(() => vi.advanceTimersByTime(1000))
  expect(s.onCommand).not.toHaveBeenCalled()
  expect(s.result.current.draft).toBe('Повысь')
  act(() => s.final('заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  act(() => s.final('Повысь на'))
  expect(s.result.current.draft).toBe('Повысь на')
  act(() => s.final('50 руб первый'))
  expect(s.onCommand).toHaveBeenCalledOnce()
  act(() => s.final('заказ'))
  expect(s.onCommand).toHaveBeenCalledWith(
    'Повысь на 50 руб первый',
    expect.objectContaining({ orderId: 'a' }),
  )
  expect(s.onCommand).toHaveBeenCalledOnce()
  s.unmount()
})
it('waits for an order suffix instead of accepting an unfinished target as the current order', () => {
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('Дима прими'))
  act(() => vi.advanceTimersByTime(300))
  expect(s.onCommand).not.toHaveBeenCalled()
  act(() => s.final('второй заказ'))
  expect(s.onCommand).toHaveBeenCalledWith('прими второй заказ', expect.anything())
  s.unmount()
})

it('executes an endpointed short command immediately rather than waiting for a window timer', () => {
  vi.useFakeTimers()
  const s = setup()
  s.recognition.endpointed = true
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('Дима бери'))
  expect(s.onCommand).toHaveBeenCalledWith('бери', expect.objectContaining({ orderId: 'a' }))
  expect(s.result.current.stage).toBe('followup')
  s.unmount()
})
it('does not cut off ongoing speech at five or ten seconds and waits for STT after speech ends', () => {
  vi.useFakeTimers()
  const s = setup()
  s.recognition.endpointed = true
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('дима'))
  act(() => s.speechStart())
  act(() => vi.advanceTimersByTime(15000))
  expect(s.result.current.phase).toBe('command')
  expect(s.result.current.stage).toBe('speaking')
  act(() => s.speechEnd())
  act(() => vi.advanceTimersByTime(6000))
  expect(s.result.current.stage).toBe('processing')
  act(() => s.final('повысь на 50 рублей на первый заказ'))
  expect(s.onCommand).toHaveBeenCalledOnce()
  expect(s.onCommand).toHaveBeenCalledWith('повысь на 50 рублей на первый заказ', expect.anything())
  s.unmount()
})
it('uses sixty seconds as a safety bound and never executes a partial command', () => {
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('дима'))
  act(() => s.speechStart())
  act(() => vi.advanceTimersByTime(60000))
  expect(s.result.current.phase).toBe('keyword')
  act(() => s.final('прими первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  s.unmount()
})

it('starts the follow-up silence timer after the assistant response ends', () => {
  vi.useFakeTimers()
  const s = setup()
  s.recognition.endpointed = true
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('Дима озвучь заказ'))
  s.rerender({ ...s.props, responding: true })
  act(() => vi.advanceTimersByTime(20000))
  expect(s.result.current.phase).toBe('command')
  expect(s.result.current.stage).toBe('responding')
  s.rerender({ ...s.props, responding: false })
  expect(s.result.current.remaining).toBe(8)
  act(() => vi.advanceTimersByTime(8000))
  expect(s.result.current.phase).toBe('keyword')
  s.unmount()
})
it('does not execute the assistant transcript during a follow-up window', () => {
  vi.useFakeTimers()
  const s = setup()
  s.recognition.endpointed = true
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('Дима'))
  s.isAssistantSpeech.mockReturnValue(true)
  act(() => s.speechStart())
  act(() => s.final('бери'))
  expect(s.onCommand).not.toHaveBeenCalled()
  expect(s.resumeSpeech).toHaveBeenCalled()
  s.unmount()
})
