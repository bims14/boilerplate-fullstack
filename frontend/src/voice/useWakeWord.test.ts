import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { splitWakeWord, useWakeWord, WAKE_COMMAND_MS } from './useWakeWord'
import type { useRecognition } from './useRecognition'
function setup(enabled = true) {
  let final!: (text: string) => void, end!: (reason: string) => void
  const recognition = {
    supported: true,
    status: 'idle',
    error: '',
    interim: '',
    stop: vi.fn(),
    start: vi.fn((callback: typeof final, options?: { onEnd: typeof end }) => {
      final = callback
      end = options!.onEnd
    }),
  } as ReturnType<typeof useRecognition>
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
  }
  return {
    ...props,
    final: (text: string) => final(text),
    end: (reason: string) => end(reason),
    ...renderHook((p: typeof props) => useWakeWord(p), { initialProps: props }),
  }
}
afterEach(() => vi.useRealTimers())
it('detects the whole code word and supports a command in the same utterance', () => {
  expect(splitWakeWord('Эдик, выбери первый заказ')).toBe('выбери первый заказ')
  expect(splitWakeWord('ЭДИК')).toBe('')
  expect(splitWakeWord('неэдик выбери')).toBeNull()
})
it('ignores commands before activation and captures the feed once at the wake word', () => {
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('ставь 300 на первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  act(() => s.end('end'))
  act(() => vi.advanceTimersByTime(300))
  act(() => s.final('эдик'))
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
  act(() => s.final('эдик'))
  act(() => vi.advanceTimersByTime(WAKE_COMMAND_MS))
  act(() => s.final('выбери первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  act(() => s.final('эдик выбери первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  hidden.mockRestore()
  s.unmount()
  act(() => s.final('эдик выбери первый заказ'))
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

it('keeps listening for multiple commands for ten seconds without extending the window', () => {
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('эдик'))
  expect(s.result.current.remaining).toBe(10)
  act(() => vi.advanceTimersByTime(5000))
  expect(s.result.current.remaining).toBe(5)
  act(() => s.final('выбери первый заказ'))
  act(() => s.end('end'))
  act(() => vi.advanceTimersByTime(300))
  act(() => s.final('озвучь заказ'))
  act(() => vi.advanceTimersByTime(650))
  expect(s.onCommand).toHaveBeenCalledTimes(2)
  expect(s.result.current.phase).toBe('command')
  act(() => vi.advanceTimersByTime(4700))
  expect(s.result.current.phase).toBe('keyword')
  expect(s.result.current.remaining).toBe(0)
  act(() => s.final('выбери второй заказ'))
  expect(s.onCommand).toHaveBeenCalledTimes(2)
  s.unmount()
})

it('uses only Edik to activate, then accepts the truncated increase transcript', () => {
  expect(splitWakeWord('Повысь')).toBeNull()
  expect(splitWakeWord('повысь на 50 первый заказ')).toBeNull()
  vi.useFakeTimers()
  const s = setup()
  act(() => vi.advanceTimersByTime(1))
  act(() => s.final('повысь на 50 первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  act(() => s.final('на 50 руб первый заказ'))
  expect(s.onCommand).not.toHaveBeenCalled()
  act(() => s.final('эдик'))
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
  act(() => s.final('Эдик Повысь'))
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
  act(() => s.final('Эдик прими'))
  act(() => vi.advanceTimersByTime(300))
  expect(s.onCommand).not.toHaveBeenCalled()
  act(() => s.final('второй заказ'))
  expect(s.onCommand).toHaveBeenCalledWith('прими второй заказ', expect.anything())
  s.unmount()
})
