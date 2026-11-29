import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { VoiceTestPage } from './App'
const voice = vi.hoisted(() => ({
  speak: vi.fn((_text: string, _settings: unknown, onFinished?: () => void) => onFinished?.()),
  stop: vi.fn(),
  duck: vi.fn(),
}))
const recognition = vi.hoisted(() => ({ callback: undefined as undefined | ((text: string) => void) }))
vi.mock('./useRecognition', () => ({
  useRecognition: () => ({
    supported: true,
    status: 'idle',
    stop: vi.fn(),
    start: (callback: (text: string) => void) => {
      recognition.callback = callback
    },
  }),
}))
vi.mock('./useSpeech', () => ({
  useSpeech: () => ({
    stop: voice.stop,
    duck: voice.duck,
    cancelPrewarm: vi.fn(),
    prewarm: vi.fn(),
    speak: voice.speak,
    latency: null,
  }),
}))
afterEach(() => {
  localStorage.clear()
  recognition.callback = undefined
  voice.speak.mockClear()
  voice.stop.mockClear()
  voice.duck.mockClear()
})
it('keeps voice, text, manual controls and rendered phone feed in sync', () => {
  localStorage.setItem('drivee.speech.v1', JSON.stringify({ enabled: true, provider: 'browser' }))
  render(<VoiceTestPage />)
  const phone = within(screen.getByRole('region', { name: 'Эмулятор телефона' }))
  expect(phone.getAllByRole('button', { name: /Открыть заказ/ })).toHaveLength(2)
  const input = screen.getByRole('textbox', { name: 'Команда для телефона' })
  fireEvent.change(input, { target: { value: 'принимай Заказы от 700 руб' } })
  fireEvent.submit(input.closest('form')!)
  expect(screen.getByLabelText('Минимальная цена заказа, ₽')).toHaveValue(700)
  expect(phone.queryAllByRole('button', { name: /Открыть заказ/ })).toHaveLength(0)
  expect(phone.getByText('Нет заказов по вашим фильтрам')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Минимальная цена заказа, ₽'), { target: { value: '0' } })
  expect(phone.getAllByRole('button', { name: /Открыть заказ/ })).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Нажмите и говорите' }))
  act(() => recognition.callback?.('принимай заказы от семисот рублей'))
  // ASR may return inflected number words; this must have the same effect as numeric text.
  expect(screen.getByLabelText('Минимальная цена заказа, ₽')).toHaveValue(700)
  expect(phone.queryAllByRole('button', { name: /Открыть заказ/ })).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
  expect(phone.getAllByRole('button', { name: /Открыть заказ/ })).toHaveLength(2)
})
it('listens to nearby smart offers only in automatic mode, not manually opened cards', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ enabled: true, provider: 'browser', listeningMode: 'smart', bargeIn: false }),
  )
  const { unmount } = render(<VoiceTestPage />)
  act(() => vi.advanceTimersByTime(500))
  expect(recognition.callback).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Открыть заказ 1-1001' }))
  act(() => vi.advanceTimersByTime(500))
  expect(recognition.callback).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть предложение' }))
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  expect(screen.getByText('Заказ рядом с вами')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Прослушать пример' })).toBeDisabled()
  act(() => vi.advanceTimersByTime(250))
  expect(recognition.callback).toBeTypeOf('function')
  act(() => recognition.callback?.('бери заказ'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByText('Заказ #1-1003 · 250 ₽')).toBeInTheDocument()
  unmount()
  vi.useRealTimers()
})

it('keeps a single dialog and announcement when several smart orders arrive together', () => {
  localStorage.setItem('drivee.speech.v1', JSON.stringify({ enabled: true, provider: 'browser' }))
  render(<VoiceTestPage />)
  const add = screen.getByRole('button', { name: 'Очень выгодный заказ' })
  fireEvent.click(add)
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  expect(screen.getByRole('heading', { name: 'Заказ #1-1003' })).toBeInTheDocument()
  expect(voice.speak).toHaveBeenCalledTimes(1)
  fireEvent.click(add)
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  expect(screen.getByRole('heading', { name: 'Заказ #1-1003' })).toBeInTheDocument()
  expect(voice.speak).toHaveBeenCalledTimes(1)
  const stopped = voice.stop.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть предложение' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(voice.stop.mock.calls.length).toBeGreaterThan(stopped)
  expect(voice.speak).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: 'Открыть заказ 1-1004' })).toBeInTheDocument()
  fireEvent.click(add)
  expect(screen.getByRole('heading', { name: 'Заказ #1-1006' })).toBeInTheDocument()
  expect(voice.speak).toHaveBeenCalledTimes(2)
})

it('announces a smart notification before listening, with no duplicate announcements from incoming orders', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ enabled: true, provider: 'browser', listeningMode: 'smart', bargeIn: false }),
  )
  let done!: () => void
  voice.speak.mockImplementationOnce((_text, _settings, onFinished) => {
    done = onFinished!
  })
  const { unmount } = render(<VoiceTestPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  act(() => vi.advanceTimersByTime(1000))
  expect(voice.speak).toHaveBeenCalledTimes(1)
  expect(recognition.callback).toBeUndefined()
  expect(screen.getByText('Озвучиваю смарт-уведомление…')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Очень выгодный заказ' }))
  expect(voice.speak).toHaveBeenCalledTimes(1)
  act(() => done())
  act(() => vi.advanceTimersByTime(250))
  expect(recognition.callback).toBeTypeOf('function')
  act(() => recognition.callback?.('принимай'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  unmount()
  vi.useRealTimers()
})

it('saves speech speed and uses it for the preview', () => {
  localStorage.setItem('drivee.speech.v1', JSON.stringify({ rate: 1.25, provider: 'browser' }))
  render(<VoiceTestPage />)
  const speed = screen.getByRole('combobox', { name: 'Скорость озвучки' })
  expect(speed).toHaveValue('1.25')
  fireEvent.change(speed, { target: { value: '1.75' } })
  expect(JSON.parse(localStorage.getItem('drivee.speech.v1')!).rate).toBe(1.75)
  fireEvent.click(screen.getByRole('button', { name: 'Прослушать пример' }))
  expect(voice.speak.mock.calls.at(-1)?.[1]).toMatchObject({ rate: 1.75 })
})

it('persists interruption settings and accepts during an unfinished announcement', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ enabled: true, provider: 'browser', listeningMode: 'smart', bargeIn: true }),
  )
  voice.speak.mockImplementationOnce(() => {})
  const { unmount } = render(<VoiceTestPage />)
  const short = screen.getByRole('switch', { name: 'Короткое объявление' })
  expect(short).toBeChecked()
  fireEvent.click(short)
  expect(JSON.parse(localStorage.getItem('drivee.speech.v1')!).shortAnnouncement).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  act(() => vi.advanceTimersByTime(1))
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(recognition.callback).toBeTypeOf('function')
  act(() => recognition.callback?.('бери заказ'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByText('Заказ #1-1003 · 250 ₽')).toBeInTheDocument()
  unmount()
  vi.useRealTimers()
})
