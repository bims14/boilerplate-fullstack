import { useReducer } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { Phone } from './Phone'
import { importVoiceScenarios } from './importScenario'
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
  expect(card.getByLabelText('Подача 0,7 км')).toBeInTheDocument()
  expect(card.getByLabelText('Поездка 3,2 км')).toBeInTheDocument()
})
it('sorts the feed by income and preserves the numbers used by voice commands', () => {
  const initial = initialPhone()
  const [first, second] = initial.orders
  const state = phoneReducer(initial, { type: 'inject', kind: 'great' })
  const dispatch = vi.fn()
  const voice = voiceState()
  const { rerender } = render(<Phone state={initial} dispatch={dispatch} voice={voice} />)

  expect(screen.getAllByRole('button', { name: /Открыть заказ / })[0]).toHaveAccessibleName(
    `Открыть заказ ${second.id}`,
  )

  rerender(<Phone state={state} dispatch={dispatch} voice={{ ...voice, speaking: true }} />)
  const [recommended, secondCard, firstCard] = screen.getAllByRole('button', { name: /Открыть заказ / })
  expect(recommended).toHaveAccessibleName(`Открыть заказ ${state.modalId}`)
  expect(recommended).toHaveTextContent('Заказ №3')
  expect(recommended).toHaveTextContent('Выгодно')
  expect(firstCard).toHaveAccessibleName(`Открыть заказ ${first.id}`)
  expect(firstCard).toHaveTextContent('Заказ №1')
  expect(secondCard).toHaveAccessibleName(`Открыть заказ ${second.id}`)
  expect(secondCard).toHaveTextContent('Заказ №2')
  fireEvent.click(recommended)
  expect(dispatch).toHaveBeenCalledWith({ type: 'select', id: state.modalId })
})
it('opens the recorded feed sorted by income and marks only the top three profitable orders', () => {
  const fares = [200, 800, 550, 450, 970]
  const [scenario] = importVoiceScenarios({
    'orders.csv': [
      'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price',
      ...fares.map((fare, index) => `${index + 1},2025-12-01 09:00:00,1,2,1000,60,${fare}`),
    ].join('\n'),
    'feed_snapshots.csv':
      'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 09:00:00,1,1;2;3;4;5,0;0;0;0;0',
    'smart_notifications.csv': 'shift_id,driver_id,order_id,sent_ts,price,pickup_m',
  })
  const state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  const dispatch = vi.fn()
  const { rerender } = render(<Phone state={state} dispatch={dispatch} />)
  const orderIds = () => screen.getAllByRole('article').map((card) => card.getAttribute('data-order-id'))
  const beneficialIds = () =>
    screen
      .getAllByRole('article')
      .filter((card) => within(card).queryByText('Выгодно'))
      .map((card) => card.getAttribute('data-order-id'))
  const statusIds = () =>
    screen
      .getAllByRole('article')
      .filter((card) => within(card).queryByRole('status'))
      .map((card) => card.getAttribute('data-order-id'))
  const highlightedIds = () =>
    screen
      .getAllByRole('article')
      .filter((card) => card.classList.contains('phone-feed-card--beneficial'))
      .map((card) => card.getAttribute('data-order-id'))

  expect(screen.getByRole('button', { name: 'Доходность' })).toHaveAttribute('aria-current', 'page')
  expect(orderIds()).toEqual(['5', '2', '3', '4', '1'])
  expect(beneficialIds()).toEqual(['5', '2', '3'])
  expect(highlightedIds()).toEqual(['5', '2', '3'])
  expect(statusIds()).toEqual(['5', '2', '3'])
  expect(within(screen.getByRole('article', { name: 'Заказ №5' })).getByRole('status')).toHaveTextContent(
    /Доходность \d+ рублей в час/,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Лента заказов' }))
  expect(dispatch).toHaveBeenLastCalledWith({ type: 'tab', tab: 'feed' })
  rerender(<Phone state={phoneReducer(state, { type: 'tab', tab: 'feed' })} dispatch={dispatch} />)
  expect(orderIds()).toEqual(['5', '2', '3', '4', '1'])
  expect(beneficialIds()).toEqual(['5', '2', '3'])
  expect(statusIds()).toEqual(['5', '2', '3'])

  const filtered = phoneReducer(state, { type: 'settings', settings: { minPrice: 950 } })
  rerender(<Phone state={filtered} dispatch={dispatch} />)
  expect(beneficialIds()).toEqual(['5'])
  expect(highlightedIds()).toEqual(['5'])
  expect(statusIds()).toEqual(['5'])

  // The recorded snapshot still contains a high-rate skipped order. It must
  // not sit above the three green, currently actionable cards.
  const skipped = structuredClone(state)
  skipped.orders.find((order) => order.id === '5')!.status = 'skipped'
  rerender(<Phone state={skipped} dispatch={dispatch} />)
  expect(orderIds().slice(0, 3)).toEqual(['2', '3', '4'])
  expect(beneficialIds()).toEqual(['2', '3', '4'])
  expect(orderIds().indexOf('5')).toBeGreaterThan(2)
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
  rerender(<Phone state={state} dispatch={dispatch} voice={{ ...voice, processing: true }} />)
  expect(screen.getByText('Проверяю заказы')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
  expect(voice.onCancel).toHaveBeenCalledTimes(2)
  const recommended = phoneReducer(state, { type: 'inject', kind: 'great' })
  rerender(<Phone state={recommended} dispatch={dispatch} voice={{ ...voice, speaking: true }} />)
  expect(screen.getByText(/Рекомендация/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Открыть рекомендованный заказ' }))
  expect(voice.onStopSpeaking).toHaveBeenCalledOnce()
  expect(dispatch).toHaveBeenCalledWith({ type: 'select', id: recommended.modalId })
})
it('shows the submitted bid on the waiting screen and can return to the feed', () => {
  const initial = initialPhone()
  const state = phoneReducer(initial, { type: 'bid', id: initial.orders[0].id, price: 300 })
  const dispatch = vi.fn()
  render(<Phone state={state} dispatch={dispatch} />)
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByRole('heading', { name: `Заказ #${initial.orders[0].id}` })).toHaveTextContent(
    'Предлагаем вашу цену300 ₽.Ожидайте ответа',
  )
  expect(dialog.queryByRole('button', { name: /Принять за/ })).not.toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Закрыть предложение' }))
  expect(dispatch).toHaveBeenCalledWith({ type: 'close' })
})
it('shows the actual Yandex connection without changing the assistant text', () => {
  const state = initialPhone()
  const voice = voiceState()
  const { rerender } = render(
    <Phone state={state} dispatch={vi.fn()} voice={{ ...voice, connectionStatus: 'idle' }} />,
  )
  const status = screen.getByRole('button', { name: 'Подключить Яндекс' })
  expect(status).not.toHaveClass('engaged')
  expect(status).toHaveTextContent('Voice AssistantНажмите, чтобы говорить')
  rerender(<Phone state={state} dispatch={vi.fn()} voice={{ ...voice, connectionStatus: 'connecting' }} />)
  expect(status).toHaveClass('engaged')
  expect(status).toHaveTextContent('Подключаю Яндекс')
  expect(status).toHaveAttribute('aria-busy', 'true')
  rerender(<Phone state={state} dispatch={vi.fn()} voice={{ ...voice, connectionStatus: 'listening' }} />)
  expect(status).toHaveClass('engaged')
  expect(status).toHaveTextContent('Voice AssistantНажмите, чтобы говорить')
  rerender(
    <Phone
      state={state}
      dispatch={vi.fn()}
      voice={{ ...voice, connectionStatus: 'idle', listening: true }}
    />,
  )
  expect(status).not.toHaveClass('engaged')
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
  expect(dialog.getByRole('button', { name: '380 ₽' })).toBeInTheDocument()
  expect(dialog.queryByText('Ориентир встречной цены · 270 ₽')).not.toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Как рассчитана цена' }))
  expect(dialog.getByText('Ориентир встречной цены · 270 ₽')).toBeInTheDocument()
  expect(dialog.getByText(/первая быстрая ставка с надбавкой 5%/)).toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Как рассчитана цена' }))
  expect(dialog.queryByText('Ориентир встречной цены · 270 ₽')).not.toBeInTheDocument()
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
  const smart = phoneReducer(initial, { type: 'inject', kind: 'nearby' })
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
  fireEvent.click(dialog.getByRole('button', { name: 'Как рассчитана цена' }))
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
it('runs all three trip stages, confirms completion and shows the visual passenger rating', () => {
  const initial = initialPhone()
  const accepted = phoneReducer(initial, { type: 'accept', id: initial.orders[0].id })
  function Harness() {
    const [state, dispatch] = useReducer(phoneReducer, accepted)
    return <Phone state={state} dispatch={dispatch} />
  }
  render(<Harness />)
  expect(screen.getByRole('heading', { name: 'Подача к пассажиру' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Детали заказа' }))
  fireEvent.click(screen.getByRole('button', { name: 'Написать пассажиру' }))
  expect(screen.getByRole('dialog', { name: 'Сообщение пассажиру' })).toHaveTextContent(
    'недоступны в демо-режиме',
  )
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: 'Я на месте' }))
  expect(screen.getByRole('heading', { name: 'Ожидание пассажира' })).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('5:00')
  fireEvent.click(screen.getByRole('button', { name: 'Начать поездку' }))
  expect(screen.getByRole('heading', { name: 'Поездка' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Завершить поездку' }))
  expect(screen.getByRole('dialog', { name: 'Завершить поездку?' })).toHaveTextContent(
    `Согласованная цена — ${accepted.orders[0].price} ₽`,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Продолжить' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Завершить поездку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Завершить' }))
  expect(screen.getByRole('dialog', { name: 'Поездка завершена' })).toHaveTextContent('Оцените пассажира')
  fireEvent.click(screen.getByRole('button', { name: 'Поставить 4 из 5' }))
  expect(screen.getByRole('button', { name: 'Поставить 4 из 5' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Пропустить' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Меню приложения' })).toHaveFocus()
})

it('opens the left navigation, closes on Escape and restores focus', () => {
  const dispatch = vi.fn()
  render(<Phone state={initialPhone()} dispatch={dispatch} />)
  const trigger = screen.getByRole('button', { name: 'Меню приложения' })
  trigger.focus()
  fireEvent.click(trigger)
  const menu = screen.getByRole('dialog', { name: 'Меню приложения' })
  expect(menu).toHaveFocus()
  expect(within(menu).getByRole('link', { name: 'Настройки' })).toHaveAttribute('href', '#voice-settings')
  fireEvent.keyDown(menu, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: 'Заказы' }))
  expect(dispatch).toHaveBeenLastCalledWith({ type: 'tab', tab: 'feed' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть меню' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('keeps the recommended order bound while waiting and closes only the recommendation', () => {
  const s = phoneReducer(initialPhone(), { type: 'inject', kind: 'great' }),
    dispatch = vi.fn(),
    voice = voiceState()
  s.focusId = s.orders[0].id
  s.logs.unshift({ id: 900, at: 0, kind: 'assistant', text: 'Фильтры обновлены.', orderId: s.orders[0].id })
  const { rerender } = render(<Phone state={s} dispatch={dispatch} voice={voice} />)
  expect(screen.getByRole('button', { name: 'Открыть рекомендованный заказ' })).toHaveTextContent(
    'Юлия · 250 ₽',
  )
  expect(screen.getByRole('article', { name: /рекомендован Димой/ })).toHaveAttribute(
    'data-order-id',
    s.modalId,
  )
  expect(
    within(screen.getByRole('article', { name: /рекомендован Димой/ })).getByText('Выгодно'),
  ).toBeInTheDocument()
  rerender(<Phone state={s} dispatch={dispatch} voice={{ ...voice, processing: true }} />)
  expect(screen.getByText('Проверяю заказы')).toBeInTheDocument()
  expect(screen.getByRole('article', { name: /рекомендован Димой/ })).toHaveAttribute(
    'data-order-id',
    s.modalId,
  )
  rerender(<Phone state={s} dispatch={dispatch} voice={{ ...voice, listening: true, processing: true }} />)
  expect(screen.getByText('Слушаю')).toBeInTheDocument()
  expect(screen.queryByText('Проверяю заказы')).not.toBeInTheDocument()
  expect(screen.queryByRole('article', { name: /рекомендован Димой/ })).not.toBeInTheDocument()
  rerender(<Phone state={s} dispatch={dispatch} voice={voice} />)
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть рекомендацию' }))
  expect(voice.onStopSpeaking).toHaveBeenCalledOnce()
  expect(dispatch).toHaveBeenCalledWith({ type: 'close', id: s.modalId, generation: s.generation })
  expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'skip' }))
})

it('does not present a generic reply as a recommendation for an unrelated focused order', () => {
  render(<Phone state={initialPhone()} dispatch={vi.fn()} voice={{ ...voiceState(), speaking: true }} />)
  expect(screen.getByText('Отвечаю')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Открыть рекомендованный заказ' })).not.toBeInTheDocument()
  expect(screen.queryByRole('article', { name: /рекомендован Димой/ })).not.toBeInTheDocument()
})

it('shows the disconnected state inside the assistant header and reconnects on click', () => {
  const voice = {
    ...voiceState(),
    connectionStatus: 'idle' as const,
    enabled: false,
    error: 'Сессия Яндекса завершена.',
  }
  const { rerender } = render(<Phone state={initialPhone()} dispatch={vi.fn()} voice={voice} />)
  const status = screen.getByRole('button', { name: 'Подключить Яндекс' })
  expect(status).toHaveClass('phone-assistant-status', 'engaged', 'disconnected')
  expect(status).toHaveTextContent('Яндекс отключён')
  expect(status).toHaveTextContent('Нажмите, чтобы подключить')
  fireEvent.click(status)
  expect(voice.onToggle).toHaveBeenCalledOnce()
  rerender(
    <Phone state={initialPhone()} dispatch={vi.fn()} voice={{ ...voice, connectionStatus: 'connecting' }} />,
  )
  expect(screen.getByRole('button', { name: 'Подключаю Яндекс' })).toBeDisabled()
  rerender(
    <Phone
      state={initialPhone()}
      dispatch={vi.fn()}
      voice={{ ...voice, connectionStatus: 'listening', error: '' }}
    />,
  )
  expect(status).not.toHaveClass('disconnected')
  expect(status).not.toHaveTextContent('Яндекс отключён')
})

it.each([50, 950])('opens an uploaded CSV notification at %s rubles as a full incoming screen', (price) => {
  const [scenario] = importVoiceScenarios({
    'orders.csv': `order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price\n42,2025-12-01 09:00:00,1,2,2000,300,${price}`,
    'feed_snapshots.csv':
      'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,2,2025-12-01 09:00:00,1,42,1500',
    'smart_notifications.csv': `shift_id,driver_id,order_id,sent_ts,price,pickup_m\n1,2,42,2025-12-01 09:00:01,${price},1500`,
  })
  let state = phoneReducer(initialPhone(), { type: 'load-scenario', scenario })
  state.modalId = undefined
  state.modalReason = undefined
  state.modalUntil = undefined
  state = phoneReducer(state, { type: 'toggle' })
  state.modalId = undefined
  state.modalReason = undefined
  state.modalUntil = undefined
  state = phoneReducer(state, { type: 'tick' })
  expect(state.modalId).toBe('42')
  expect(state.modalReason).toBe('nearby')
  const dispatch = vi.fn()
  const { rerender } = render(<Phone state={state} dispatch={dispatch} />)
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('Смарт-уведомление')).toBeInTheDocument()
  expect(dialog.getByRole('group', { name: /Зоны маршрута/ })).toBeInTheDocument()
  expect(dialog.getByRole('button', { name: `Принять за ${price} ₽` })).toBeInTheDocument()
  expect(dialog.getByRole('button', { name: 'Пропустить заказ' })).toBeInTheDocument()
  expect(screen.queryByText(/Смарт-уведомление · заказ #/)).not.toBeInTheDocument()
  state = phoneReducer(state, {
    type: 'command',
    text: 'бери',
    generation: state.generation,
    orderId: '42',
    intent: { kind: 'accept', price: 0, pickup_m: 0 },
  })
  expect(state.activeId).toBe('42')
  // Even switching tabs cannot hide the active trip behind the feed.
  state = phoneReducer(state, { type: 'tab', tab: 'income' })
  rerender(<Phone state={state} dispatch={dispatch} />)
  expect(screen.getByRole('region', { name: 'Поездка · заказ #42' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
