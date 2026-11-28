import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useRecognition, type Recognition } from './useRecognition'
const instances: Recognition[] = []
const latest = () => instances[instances.length - 1]
class FakeRecognition implements Recognition {
  lang = ''
  continuous = false
  interimResults = false
  maxAlternatives = 1
  onstart: Recognition['onstart'] = null
  onend: Recognition['onend'] = null
  onerror: Recognition['onerror'] = null
  onresult: Recognition['onresult'] = null
  constructor() {
    instances.push(this)
  }
  start = vi.fn(() => this.onstart?.())
  stop = vi.fn(() => this.onend?.())
  abort = vi.fn()
}
afterEach(() => vi.unstubAllGlobals())
it('starts only on click, applies final transcript once, ignores interim text and aborts on unmount', () => {
  vi.stubGlobal('SpeechRecognition', FakeRecognition)
  const callback = vi.fn(),
    { result, unmount } = renderHook(() => useRecognition())
  expect(result.current.status).toBe('idle')
  act(() => result.current.start(callback))
  expect(latest().start).toHaveBeenCalledOnce()
  expect(latest().lang).toBe('ru-RU')
  act(() =>
    latest().onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'ставь' } }] }),
  )
  expect(callback).not.toHaveBeenCalled()
  act(() =>
    latest().onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: 'Ставь четыреста' } }],
    }),
  )
  expect(callback).toHaveBeenCalledWith('Ставь четыреста')
  expect(latest().stop).toHaveBeenCalledOnce()
  act(() => result.current.start(callback))
  unmount()
  expect(latest().abort).toHaveBeenCalled()
})
it('reports denied microphone access and prevents late results from acting', () => {
  vi.stubGlobal('SpeechRecognition', FakeRecognition)
  const callback = vi.fn(),
    { result } = renderHook(() => useRecognition())
  act(() => result.current.start(callback))
  act(() => latest().onerror?.({ error: 'not-allowed' }))
  expect(result.current.error).toContain('запрещён')
  expect(result.current.status).toBe('idle')
  expect(latest().onresult).toBeNull()
  expect(callback).not.toHaveBeenCalled()
})
