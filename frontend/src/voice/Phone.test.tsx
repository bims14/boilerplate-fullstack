import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { Phone } from './Phone'
import { initialPhone, phoneReducer, quickBidPrices, roundFare } from './model'

const voiceState = () => ({
  enabled: true,
  label: 'Дима',
  listening: false,
  supported: true,
  error: '',
  onToggle: vi.fn(),
  onSpeak: vi.fn(),
  onCancel: vi.fn(),
  onStopSpeaking: vi.fn(),
})
it('filters by pickup distance and labels pickup separately from trip length', () => {
  const state = phoneReducer(initialPhone(), { type: 'settings', settings: { maxPickup: 1 } })
  render(<Phone state={state} dispatch={vi.fn()} />)
  expect(screen.queryByRole('button', { name: 'Открыть заказ 1-1001' })).not.toBeInTheDocument()
  const card = within(screen.getByRole('button', { name: 'Открыть заказ 1-1002' }))
  expect(card.getByText('Подача 0,7 км')).toBeInTheDocument()
  expect(card.getByText('Поездка 3,2 км')).toBeInTheDocument()
})
it('switches between all four assistant states with working controls', () => {
  const state = initialPhone(),
    voice = voiceState(),
    dispatch = vi.fn()
  const { rerender } = render(
    <Phone state={state} dispatch={dispatch} voice={{ ...voice, enabled: false }} />,
  )
  expect(screen.queryByRole('region', { name: 'Голосовой помощник' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Дима: голосовое управление лентой' }))
  expect(voice.onToggle).toHaveBeenCalledOnce()
  rerender(<Phone state={state} dispatch={dispatch} voice={voice} />)
  fireEvent.click(screen.getByRole('button', { name: 'Говорить' }))
  expect(voice.onSpeak).toHaveBeenCalledOnce()
  rerender(<Phone state={state} dispatch={dispatch} voice={{ ...voice, listening: true }} />)
  expect(screen.getByText('Слушаю')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
  expect(voice.onCancel).toHaveBeenCalledOnce()
  rerender(<Phone state={state} dispatch={dispatch} voice={{ ...voice, speaking: true }} />)
  expect(screen.getByText('Отвечаю')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Открыть заказ' }))
  expect(voice.onStopSpeaking).toHaveBeenCalledOnce()
  expect(dispatch).toHaveBeenCalledWith({ type: 'select', id: state.focusId })
})
it('offers three percentage bids and rounds a custom price to tens', () => {
  const initial = initialPhone(),
    dispatch = vi.fn()
  const state = phoneReducer(initial, { type: 'select', id: initial.orders[0].id })
  render(<Phone state={state} dispatch={dispatch} />)
  const dialog = within(screen.getByRole('dialog'))
  for (const price of [270, 280, 300]) {
    fireEvent.click(dialog.getByRole('button', { name: `${price} ₽` }))
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'bid', id: state.modalId, price })
  }
  expect(dialog.queryByLabelText('Своя цена, ₽')).not.toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Редактировать цену' }))
  fireEvent.change(dialog.getByLabelText('Своя цена, ₽'), { target: { value: '271' } })
  fireEvent.submit(dialog.getByLabelText('Своя цена, ₽').closest('form')!)
  expect(dispatch).toHaveBeenLastCalledWith({ type: 'bid', id: state.modalId, price: 280 })
  fireEvent.change(dialog.getByLabelText('Своя цена, ₽'), { target: { value: '240' } })
  expect(dialog.getByRole('button', { name: 'Предложить — ₽' })).toBeDisabled()
})
it('closes a manual card and skips an automatically opened smart offer', () => {
  const initial = initialPhone(),
    dispatch = vi.fn()
  const manual = phoneReducer(initial, { type: 'select', id: initial.orders[0].id })
  const { rerender } = render(<Phone state={manual} dispatch={dispatch} />)
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть предложение' }))
  expect(dispatch).toHaveBeenLastCalledWith({ type: 'close' })
  const smart = phoneReducer(initial, { type: 'inject', kind: 'great' })
  rerender(<Phone state={smart} dispatch={dispatch} />)
  expect(screen.getByText('Смарт-уведомление')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Пропустить заказ' }))
  expect(dispatch).toHaveBeenLastCalledWith({ type: 'skip', id: smart.modalId })
  expect(
    phoneReducer(smart, { type: 'skip', id: smart.modalId! }).orders.find((o) => o.id === smart.modalId)
      ?.status,
  ).toBe('skipped')
})
it('shows the calculated fare and waits for confirmation after filling it in', () => {
  const initial = initialPhone(0, true)
  const state = phoneReducer(initial, { type: 'select', id: initial.orders[0].id })
  const dispatch = vi.fn()
  render(<Phone state={state} dispatch={dispatch} />)
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('Ориентир встречной цены · 210 ₽')).toBeInTheDocument()
  expect(dialog.getByText(/Подача 1,9 мин \+ поездка 11,1 мин/)).toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Подставить 210 ₽' }))
  expect(dialog.getByLabelText('Своя цена, ₽')).toHaveValue(210)
  expect(dispatch).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole('button', { name: 'Предложить 210 ₽' }))
  expect(dispatch).toHaveBeenCalledWith({ type: 'bid', id: state.modalId, price: 210 })
})
it('rounds percentages upward to tens without floating point drift', () => {
  expect(quickBidPrices(250)).toEqual([270, 280, 300])
  expect(quickBidPrices(410)).toEqual([440, 460, 500])
  expect(roundFare(300.00000000001)).toBe(300)
})
