import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { VoiceTestPage } from './App'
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
    stop: vi.fn(),
    cancelPrewarm: vi.fn(),
    prewarm: vi.fn(),
    speak: vi.fn(),
    latency: null,
  }),
}))
afterEach(() => {
  localStorage.clear()
  recognition.callback = undefined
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
