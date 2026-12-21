import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { VoiceTestPage } from './App'
import { speechDefaults } from './speech'

function renderOnlinePage(ui: Parameters<typeof render>[0]) {
  const result = render(ui)
  const goOnline = () => {
    const button = screen.queryByRole('button', { name: 'Выйти на линию' })
    if (button) fireEvent.click(button)
  }
  goOnline()
  return {
    ...result,
    rerender(next: Parameters<typeof render>[0]) {
      result.rerender(next)
      goOnline()
    },
  }
}

import type { DuplexVoiceProps } from './DuplexVoice'
const duplex = vi.hoisted(() => ({ props: undefined as DuplexVoiceProps | undefined }))
vi.mock('./DuplexVoice', () => ({
  DuplexVoice: (props: DuplexVoiceProps) => {
    duplex.props = props
    return null
  },
}))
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
vi.mock('./useVADRecognition', () => ({
  useVADRecognition: () => ({
    supported: true,
    status: 'idle',
    error: '',
    interim: '',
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
// These regression scenarios exercise the explicitly selected legacy engine.
beforeEach(() => {
  localStorage.setItem('drivee.speech.v1', JSON.stringify({ ...speechDefaults, engine: 'routerai' }))
})
afterEach(() => {
  duplex.props = undefined
  localStorage.clear()
  recognition.callback = undefined
  voice.speak.mockClear()
  voice.stop.mockClear()
  voice.duck.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
it('selects Yandex without opening the microphone and preserves RouterAI settings', () => {
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      model: 'x-ai/grok-voice-tts-1.0',
    }),
  )
  const { rerender } = renderOnlinePage(<VoiceTestPage settingsPage />)
  fireEvent.change(screen.getByRole('combobox', { name: 'Голосовой движок' }), {
    target: { value: 'yandex' },
  })
  expect(screen.queryByRole('combobox', { name: 'Распознавание речи · RouterAI' })).not.toBeInTheDocument()
  expect(screen.queryByRole('combobox', { name: 'Модель Text to Speech' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Прослушать пример' })).toBeDisabled()
  rerender(<VoiceTestPage />)
  expect(screen.getByRole('button', { name: 'Подключить Диму · Яндекс' })).toBeEnabled()
  expect(voice.speak).not.toHaveBeenCalled()
  expect(JSON.parse(localStorage.getItem('drivee.speech.v1')!)).toMatchObject({
    engine: 'yandex',
    model: 'x-ai/grok-voice-tts-1.0',
  })
})
it('keeps filters and orders when navigating between testing and unified settings', () => {
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ ...speechDefaults, engine: 'routerai', enabled: true, provider: 'browser' }),
  )
  const { rerender } = renderOnlinePage(<VoiceTestPage />)
  expect(screen.queryByLabelText('Минимальная цена заказа, ₽')).not.toBeInTheDocument()
  const input = screen.getByRole('textbox', { name: 'Команда для телефона' })
  fireEvent.change(input, { target: { value: 'принимай Заказы от 700 руб' } })
  fireEvent.submit(input.closest('form')!)
  expect(screen.getByText('Нет заказов по вашим фильтрам')).toBeInTheDocument()
  rerender(<VoiceTestPage settingsPage />)
  expect(screen.getByLabelText('Минимальная цена заказа, ₽')).toHaveValue(700)
  fireEvent.change(screen.getByLabelText('Минимальная цена заказа, ₽'), { target: { value: '0' } })
  rerender(<VoiceTestPage />)
  expect(screen.getAllByRole('button', { name: /Открыть заказ/ })).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Нажмите и говорите' }))
  act(() => recognition.callback?.('принимай заказы от семисот рублей'))
  expect(screen.getByText('Нет заказов по вашим фильтрам')).toBeInTheDocument()
  rerender(<VoiceTestPage settingsPage />)
  expect(screen.getByLabelText('Минимальная цена заказа, ₽')).toHaveValue(700)
  fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
  rerender(<VoiceTestPage />)
  expect(screen.getAllByRole('button', { name: /Открыть заказ/ })).toHaveLength(2)
})
it('listens to nearby smart offers only in automatic mode, not manually opened cards', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      provider: 'browser',
      listeningMode: 'smart',
      bargeIn: false,
    }),
  )
  const { unmount } = renderOnlinePage(<VoiceTestPage />)
  act(() => vi.advanceTimersByTime(500))
  expect(recognition.callback).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Открыть заказ 1-1001' }))
  act(() => vi.advanceTimersByTime(500))
  expect(recognition.callback).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть предложение' }))
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  expect(screen.getByText('Заказ рядом с вами')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Прослушать пример' })).not.toBeInTheDocument()
  act(() => vi.advanceTimersByTime(250))
  expect(recognition.callback).toBeTypeOf('function')
  act(() => recognition.callback?.('бери заказ'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByText('Заказ #1-1003 · 250 ₽')).toBeInTheDocument()
  unmount()
  vi.useRealTimers()
})

it('keeps a single recommendation in the feed while several profitable orders arrive', () => {
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ ...speechDefaults, engine: 'routerai', enabled: true, provider: 'browser' }),
  )
  renderOnlinePage(<VoiceTestPage />)
  const add = screen.getByRole('button', { name: 'Очень выгодный заказ' })
  fireEvent.click(add)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByText(/Дима рекомендует этот заказ/)).toBeInTheDocument()
  expect(voice.speak).toHaveBeenCalledTimes(1)
  fireEvent.click(add)
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getAllByText(/Дима рекомендует этот заказ/)).toHaveLength(1)
  expect(voice.speak).toHaveBeenCalledTimes(1)
  const stopped = voice.stop.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Пропусти' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(voice.stop.mock.calls.length).toBeGreaterThan(stopped)
  expect(voice.speak).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('button', { name: 'Открыть заказ 1-1004' })).toBeInTheDocument()
  fireEvent.click(add)
  expect(screen.getByText(/Дима рекомендует этот заказ/)).toBeInTheDocument()
  expect(voice.speak).toHaveBeenCalledTimes(3)
})

it('keeps an unprofitable nearby popup silent while listening for a decision', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      provider: 'browser',
      listeningMode: 'smart',
      bargeIn: false,
    }),
  )
  const { unmount } = renderOnlinePage(<VoiceTestPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  act(() => vi.advanceTimersByTime(1000))
  expect(voice.speak).not.toHaveBeenCalled()
  expect(recognition.callback).toBeTypeOf('function')
  fireEvent.click(screen.getByRole('button', { name: 'Очень выгодный заказ' }))
  expect(voice.speak).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(250))
  expect(recognition.callback).toBeTypeOf('function')
  act(() => recognition.callback?.('принимай'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  unmount()
  vi.useRealTimers()
})

it('saves speech speed and uses it for the preview', () => {
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ ...speechDefaults, engine: 'routerai', rate: 1.25, provider: 'browser' }),
  )
  renderOnlinePage(<VoiceTestPage settingsPage />)
  const speed = screen.getByRole('combobox', { name: 'Скорость озвучки' })
  expect(speed).toHaveValue('1.25')
  fireEvent.change(speed, { target: { value: '1.75' } })
  expect(JSON.parse(localStorage.getItem('drivee.speech.v1')!).rate).toBe(1.75)
  fireEvent.click(screen.getByRole('button', { name: 'Прослушать пример' }))
  expect(voice.speak.mock.calls.at(-1)?.[1]).toMatchObject({ rate: 1.75 })
})

it('persists interruption settings and applies a bound duplex API decision', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      provider: 'browser',
      listeningMode: 'smart',
      bargeIn: true,
    }),
  )
  const { unmount, rerender } = renderOnlinePage(<VoiceTestPage settingsPage />)
  const short = screen.getByRole('switch', { name: 'Короткое объявление' })
  expect(short).toBeChecked()
  fireEvent.click(short)
  expect(JSON.parse(localStorage.getItem('drivee.speech.v1')!).shortAnnouncement).toBe(false)
  rerender(<VoiceTestPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  act(() => vi.advanceTimersByTime(1))
  expect(duplex.props?.orderId).toBe('1-1003')
  expect(recognition.callback).toBeUndefined()
  act(() =>
    duplex.props?.onDecision(
      { action: 'ACCEPT', order_id: '1-1003', generation: 0, revision: 0, command_id: 'accept-1' },
      'Дима, бери',
    ),
  )
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByText('Заказ #1-1003 · 250 ₽')).toBeInTheDocument()
  unmount()
  vi.useRealTimers()
})
it('simulates a passenger accepting a voice bid while the order stream is paused', () => {
  vi.useFakeTimers()
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.1)
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      provider: 'browser',
      listeningMode: 'smart',
      bargeIn: true,
    }),
  )
  const { unmount } = renderOnlinePage(<VoiceTestPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  act(() => vi.advanceTimersByTime(1))
  act(() =>
    duplex.props?.onDecision(
      { action: 'INCREASE', price: 275, order_id: '1-1003', generation: 0, revision: 0, command_id: 'bid-1' },
      'Дима, повысь на десять процентов',
    ),
  )
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(screen.getByText('Пассажир рассматривает цену')).toBeInTheDocument()
  expect(screen.getByText('Заказ #1-1003 · ставка 280 ₽')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Завершить поездку' })).not.toBeInTheDocument()
  act(() => vi.advanceTimersByTime(3000))
  expect(screen.queryByText('Пассажир рассматривает цену')).not.toBeInTheDocument()
  expect(screen.getByText('Пассажир согласовал 280 ₽ вместо 250 ₽')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Я на месте' }))
  fireEvent.click(screen.getByRole('button', { name: 'Начать поездку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Завершить поездку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Завершить' }))
  fireEvent.click(screen.getByRole('button', { name: 'Пропустить' }))
  const phone = within(screen.getByRole('region', { name: 'Эмулятор телефона' }))
  fireEvent.click(phone.getByRole('button', { name: 'Доходы' }))
  expect(phone.getByRole('heading', { name: 'Доход за смену' })).toBeInTheDocument()
  expect(phone.getByText('280 ₽', { selector: 'strong' })).toBeInTheDocument()
  unmount()
  random.mockRestore()
  vi.useRealTimers()
})
it('shows rejection and allows a new textual bid with a fresh passenger response', () => {
  vi.useFakeTimers()
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.99)
  const { unmount } = renderOnlinePage(<VoiceTestPage />)
  const input = screen.getByRole('textbox', { name: 'Команда для телефона' })
  fireEvent.change(input, { target: { value: 'ставь 300' } })
  fireEvent.submit(input.closest('form')!)
  act(() => vi.advanceTimersByTime(3000))
  expect(screen.getByText('Пассажир отклонил 300 ₽. Попробуйте другую ставку.')).toBeInTheDocument()
  random.mockReturnValue(0)
  fireEvent.change(input, { target: { value: 'ставь 260' } })
  fireEvent.submit(input.closest('form')!)
  expect(screen.getByText('Заказ #1-1001 · ставка 260 ₽')).toBeInTheDocument()
  act(() => vi.advanceTimersByTime(3000))
  expect(screen.getByText('Пассажир согласовал 260 ₽ вместо 250 ₽')).toBeInTheDocument()
  unmount()
  random.mockRestore()
  vi.useRealTimers()
})
it('keeps the sampled passenger delay when settings change and leaves the dialog open during bidding', () => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  const { unmount, rerender } = renderOnlinePage(<VoiceTestPage settingsPage />)
  fireEvent.change(screen.getByLabelText('Ответ пассажира: минимум, с'), { target: { value: '4' } })
  fireEvent.change(screen.getByLabelText('Ответ пассажира: максимум, с'), { target: { value: '6' } })
  rerender(<VoiceTestPage />)
  const input = screen.getByRole('textbox', { name: 'Команда для телефона' })
  fireEvent.change(input, { target: { value: 'ставь 300' } })
  fireEvent.submit(input.closest('form')!)
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  act(() => vi.advanceTimersByTime(2000))
  rerender(<VoiceTestPage settingsPage />)
  fireEvent.change(screen.getByLabelText('Ответ пассажира: минимум, с'), { target: { value: '1' } })
  fireEvent.change(screen.getByLabelText('Ответ пассажира: максимум, с'), { target: { value: '1' } })
  rerender(<VoiceTestPage />)
  act(() => vi.advanceTimersByTime(2999))
  expect(screen.getByRole('heading', { name: /Заказ #/ })).toHaveTextContent(
    'Предлагаем вашу цену300 ₽.Ожидайте ответа',
  )
  act(() => vi.advanceTimersByTime(1))
  expect(screen.getByText('Пассажир согласовал 300 ₽ вместо 250 ₽')).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(JSON.parse(localStorage.getItem('drivee.bid.v1')!)).toEqual({ min: 1, max: 1 })
  unmount()
})
it('targets the explicit feed number instead of a different selected order and rejects missing numbers', () => {
  const { unmount } = renderOnlinePage(<VoiceTestPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Открыть заказ 1-1002' }))
  const input = screen.getByRole('textbox', { name: 'Команда для телефона' })
  fireEvent.change(input, { target: { value: 'выбери девятый заказ' } })
  fireEvent.submit(input.closest('form')!)
  expect(screen.getByRole('alert')).toHaveTextContent('В ленте нет заказа под номером 9')
  fireEvent.change(input, { target: { value: 'повысь на 50 рублей на первый заказ' } })
  fireEvent.submit(input.closest('form')!)
  expect(screen.getByRole('heading', { name: 'Заказ #1-1001' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: /Заказ #/ })).toHaveTextContent(
    'Предлагаем вашу цену300 ₽.Ожидайте ответа',
  )
  unmount()
})
it('activates feed commands with the code word and selects or bids on the first order', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      provider: 'browser',
      wakeWordEnabled: true,
      echoCancellation: false,
    }),
  )
  const { unmount } = renderOnlinePage(<VoiceTestPage />)
  act(() => vi.advanceTimersByTime(1))
  act(() => recognition.callback?.('выбери первый заказ'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  act(() => recognition.callback?.('дима выбери первый заказ'))
  expect(screen.getByRole('heading', { name: 'Заказ #1-1001' })).toBeInTheDocument()
  act(() => recognition.callback?.('дима повысь на 50 рублей на первый заказ'))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: /Заказ #/ })).toHaveTextContent(
    'Предлагаем вашу цену300 ₽.Ожидайте ответа',
  )
  unmount()
})
it('starts a follow-up window after selecting an order without waiting ten seconds', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      provider: 'browser',
      wakeWordEnabled: true,
      echoCancellation: false,
    }),
  )
  const { unmount } = renderOnlinePage(<VoiceTestPage />)
  act(() => vi.advanceTimersByTime(1))
  act(() => recognition.callback?.('дима'))
  expect(screen.getAllByText('Жду команду · 5 с')[0]).toBeInTheDocument()
  act(() => vi.advanceTimersByTime(2000))
  expect(screen.getAllByText('Жду команду · 3 с')[0]).toBeInTheDocument()
  act(() => recognition.callback?.('выбери второй заказ'))
  expect(screen.getByRole('heading', { name: 'Заказ #1-1002' })).toBeInTheDocument()
  act(() => recognition.callback?.('повысь на 50 рублей'))
  act(() => vi.advanceTimersByTime(650))
  expect(screen.getByRole('heading', { name: /Заказ #/ })).toHaveTextContent(
    'Предлагаем вашу цену460 ₽.Ожидайте ответа',
  )
  unmount()
})
it.each(['возьми первый заказ', 'прими первый заказ', 'повысь на 50 первый заказ'])(
  'executes %s from the feed after waking Dima, without opening a card first',
  (command) => {
    vi.useFakeTimers()
    const { unmount } = renderOnlinePage(<VoiceTestPage />)
    const phone = within(screen.getByRole('region', { name: 'Эмулятор телефона' }))
    const enable = phone.getByRole('button', { name: 'Дима: голосовое управление лентой' })
    expect(enable).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(enable)
    expect(enable).toHaveAttribute('aria-pressed', 'true')
    act(() => vi.advanceTimersByTime(1))
    act(() => recognition.callback?.('дима'))
    expect(phone.getByText('Слушаю')).toBeInTheDocument()
    act(() => recognition.callback?.(command))
    if (command.startsWith('повысь')) {
      expect(phone.getByRole('heading', { name: /Заказ #/ })).toHaveTextContent(
        'Предлагаем вашу цену300 ₽.Ожидайте ответа',
      )
      expect(phone.getByRole('heading', { name: 'Заказ #1-1001' })).toBeInTheDocument()
    } else {
      expect(phone.getByText('Заказ #1-1001 · 250 ₽')).toBeInTheDocument()
      expect(phone.getByRole('button', { name: 'Я на месте' })).toBeInTheDocument()
    }
    unmount()
  },
)

it('wakes on Dima and accepts a transcript with the increase verb missing', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      provider: 'browser',
      wakeWordEnabled: true,
      echoCancellation: false,
    }),
  )
  const { unmount, rerender } = renderOnlinePage(<VoiceTestPage />)
  act(() => vi.advanceTimersByTime(1))
  act(() => recognition.callback?.('дима'))
  expect(screen.getAllByText('Жду команду · 5 с')[0]).toBeInTheDocument()
  act(() => recognition.callback?.('на 50 руб первый заказ'))
  expect(screen.getByRole('heading', { name: /Заказ #/ })).toHaveTextContent(
    'Предлагаем вашу цену300 ₽.Ожидайте ответа',
  )
  rerender(<VoiceTestPage logsPage />)
  expect(screen.getByText('Кодовое слово распознано; жду начало команды до 5 секунд.')).toBeInTheDocument()
  unmount()
})
it('downloads the current diagnostic journal as JSON', () => {
  vi.useFakeTimers()
  const createObjectURL = vi.fn(() => 'blob:voice-logs'),
    revokeObjectURL = vi.fn()
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createObjectURL
      static revokeObjectURL = revokeObjectURL
    },
  )
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const { unmount } = renderOnlinePage(<VoiceTestPage logsPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Скачать логи (JSON)' }))
  expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
  expect(click).toHaveBeenCalledOnce()
  const anchor = click.mock.instances[0] as HTMLAnchorElement
  expect(anchor.download).toBe('smart-notifications-logs-1.json')
  act(() => vi.advanceTimersByTime(1000))
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:voice-logs')
  unmount()
})

it('separates settings, diagnostics and test controls while preserving the session', () => {
  const { rerender } = renderOnlinePage(<VoiceTestPage />)
  expect(screen.getByRole('textbox', { name: 'Команда для телефона' })).toBeInTheDocument()
  expect(screen.queryByRole('log')).not.toBeInTheDocument()
  expect(screen.queryByRole('combobox', { name: 'Скорость озвучки' })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Журнал и диагностика' })).toHaveAttribute('href', '#voice-logs')
  fireEvent.click(screen.getByRole('button', { name: 'Добавить заказ' }))
  rerender(<VoiceTestPage settingsPage />)
  expect(screen.getByRole('heading', { name: 'Все настройки' })).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: 'Скорость озвучки' })).toBeInTheDocument()
  expect(screen.getByLabelText('Ответ пассажира: минимум, с')).toBeInTheDocument()
  expect(screen.getByLabelText('Минимальная цена заказа, ₽')).toBeInTheDocument()
  expect(screen.queryByRole('log')).not.toBeInTheDocument()
  rerender(<VoiceTestPage logsPage />)
  expect(screen.getByRole('heading', { name: 'Журнал и диагностика' })).toBeInTheDocument()
  expect(screen.getByRole('log')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Команда для телефона' })).not.toBeInTheDocument()
  expect(screen.queryByLabelText('Минимальная цена заказа, ₽')).not.toBeInTheDocument()
  expect(screen.getByText('Новый заказ #1-1003 · 330 ₽')).toBeInTheDocument()
  rerender(<VoiceTestPage />)
  expect(screen.getByRole('button', { name: 'Открыть заказ 1-1003' })).toBeInTheDocument()
})

it('assembles a fragmented voice increase without reporting incomplete words as unknown commands', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      provider: 'browser',
      wakeWordEnabled: true,
      echoCancellation: false,
    }),
  )
  const { unmount, rerender } = renderOnlinePage(<VoiceTestPage />)
  act(() => vi.advanceTimersByTime(1))
  act(() => recognition.callback?.('Дима Повысь'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  act(() => recognition.callback?.('на 50 руб'))
  act(() => vi.advanceTimersByTime(300))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  act(() => recognition.callback?.('первый заказ'))
  expect(screen.getByRole('heading', { name: /Заказ #/ })).toHaveTextContent(
    'Предлагаем вашу цену300 ₽.Ожидайте ответа',
  )
  rerender(<VoiceTestPage logsPage />)
  expect(screen.queryByText(/Не распознано/)).not.toBeInTheDocument()
  expect(screen.getAllByText('Фрагмент голосовой команды.')).toHaveLength(3)
  unmount()
})

it.each(['Дима Повысь первый заказ на 50 руб', 'Дима Повысь заказ на 50 руб первый'])(
  'immediately submits the full phrase from the uploaded logs: %s',
  (transcript) => {
    vi.useFakeTimers()
    localStorage.setItem(
      'drivee.speech.v1',
      JSON.stringify({
        ...speechDefaults,
        engine: 'routerai',
        enabled: true,
        provider: 'browser',
        wakeWordEnabled: true,
        echoCancellation: false,
      }),
    )
    const { unmount } = renderOnlinePage(<VoiceTestPage />)
    act(() => vi.advanceTimersByTime(1))
    act(() => recognition.callback?.(transcript))
    expect(screen.getByRole('heading', { name: /Заказ #/ })).toHaveTextContent(
      'Предлагаем вашу цену300 ₽.Ожидайте ответа',
    )
    expect(screen.getByRole('heading', { name: 'Заказ #1-1001' })).toBeInTheDocument()
    unmount()
  },
)

it('persists each TTS model and restores it for the preview', () => {
  const models = [
    'google/gemini-3.1-flash-tts-preview',
    'microsoft/mai-voice-2.1-flash',
    'x-ai/grok-voice-tts-1.0',
  ]
  const { unmount } = renderOnlinePage(<VoiceTestPage settingsPage />)
  const select = screen.getByRole('combobox', { name: 'Модель Text to Speech' })
  for (const model of models) {
    fireEvent.change(select, { target: { value: model } })
    expect(JSON.parse(localStorage.getItem('drivee.speech.v1')!).model).toBe(model)
    fireEvent.click(screen.getByRole('button', { name: 'Прослушать пример' }))
    expect(voice.speak.mock.calls.at(-1)?.[1]).toMatchObject({ model })
  }
  unmount()
  renderOnlinePage(<VoiceTestPage settingsPage />)
  expect(screen.getByRole('combobox', { name: 'Модель Text to Speech' })).toHaveValue(models[2])
})

it('speaks the feed command result immediately while the follow-up window remains open', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'routerai',
      enabled: true,
      provider: 'browser',
      wakeWordEnabled: true,
    }),
  )
  renderOnlinePage(<VoiceTestPage />)
  act(() => vi.advanceTimersByTime(1))
  voice.speak.mockClear()
  act(() => recognition.callback?.('Дима сколько заработал'))
  act(() => vi.advanceTimersByTime(650))
  expect(voice.speak).toHaveBeenCalledWith(expect.stringContaining('Заработано'), expect.anything())
  expect(screen.getAllByText('Можно продолжить · 8 с').length).toBeGreaterThan(0)
})

it.each([
  ['Дима, повыси на 50 рублей на первый заказ.', '1-1001', 300],
  ['Дима, повысь на пятьдесят рублей на первый заказ', '1-1001', 300],
  ['добавь 50 рублей к второму заказу', '1-1002', 460],
] as const)('executes the logged text against the intended order: %s', (text, orderId, price) => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  renderOnlinePage(<VoiceTestPage />)
  const input = screen.getByRole('textbox', { name: 'Команда для телефона' })
  fireEvent.change(input, { target: { value: text } })
  fireEvent.submit(input.closest('form')!)
  expect(screen.getByRole('heading', { name: `Заказ #${orderId}` })).toHaveTextContent(
    `Предлагаем вашу цену${price} ₽.Ожидайте ответа`,
  )
  expect(screen.getByRole('heading', { name: `Заказ #${orderId}` })).toBeInTheDocument()
  expect(fetcher).not.toHaveBeenCalled()
})

it('starts a command from the Speak button without a wake word, and cancels back to idle', () => {
  vi.useFakeTimers()
  renderOnlinePage(<VoiceTestPage />)
  const phone = within(screen.getByRole('region', { name: 'Эмулятор телефона' }))
  fireEvent.click(phone.getByRole('button', { name: 'Дима: голосовое управление лентой' }))
  act(() => vi.advanceTimersByTime(1))
  fireEvent.click(phone.getByRole('button', { name: 'Говорить' }))
  expect(phone.getByText('Слушаю')).toBeInTheDocument()
  fireEvent.click(phone.getByRole('button', { name: 'Отмена' }))
  expect(phone.getByRole('button', { name: 'Говорить' })).toBeInTheDocument()
  fireEvent.click(phone.getByRole('button', { name: 'Говорить' }))
  act(() => recognition.callback?.('возьми первый заказ'))
  expect(phone.getByText('Заказ #1-1001 · 250 ₽')).toBeInTheDocument()
})

it('displays dictated driver rules on the left and applies them to the feed', () => {
  vi.useFakeTimers()
  renderOnlinePage(<VoiceTestPage />)
  const rules = within(screen.getByRole('region', { name: 'Правила водителя' }))
  expect(rules.getAllByText('Без ограничения')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Дима: голосовое управление лентой' }))
  act(() => vi.advanceTimersByTime(1))
  const say = (text: string) => {
    act(() => recognition.callback?.(text))
    act(() => vi.advanceTimersByTime(700))
  }
  say('Дима, подача до двух километров и минимальная цена двести пятьдесят рублей')
  expect(rules.getByText('До 2 км')).toBeInTheDocument()
  expect(rules.getByText('250 ₽')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: /Открыть заказ / })).toHaveLength(2)
  say('Дима, минимальная цена пятьсот рублей')
  expect(rules.getByText('500 ₽')).toBeInTheDocument()
  expect(screen.getByText('Нет заказов по вашим фильтрам')).toBeInTheDocument()
  say('Дима, без минимальной цены')
  expect(rules.getByText('До 2 км')).toBeInTheDocument()
  expect(rules.getByText('Без ограничения')).toBeInTheDocument()
  say('Дима, сбрось правила')
  expect(rules.getAllByText('Без ограничения')).toHaveLength(2)
  expect(screen.getAllByRole('button', { name: /Открыть заказ / })).toHaveLength(2)
})

it('starts offline and reveals the order feed only after the driver goes online', () => {
  render(<VoiceTestPage />)
  const phone = within(screen.getByRole('region', { name: 'Эмулятор телефона' }))
  expect(phone.getByRole('heading', { name: 'Вы не на линии' })).toBeInTheDocument()
  expect(phone.queryByRole('article')).not.toBeInTheDocument()
  expect(phone.queryByRole('button', { name: 'Приоритет заказов' })).not.toBeInTheDocument()
  expect(phone.getByRole('button', { name: 'Voice Assistant' })).toBeDisabled()
  expect(phone.getByRole('button', { name: 'Дима: голосовое управление лентой' })).toBeDisabled()
  fireEvent.click(phone.getByRole('button', { name: 'Меню приложения' }))
  expect(phone.getByRole('dialog', { name: 'Меню приложения' })).toBeInTheDocument()
  fireEvent.keyDown(phone.getByRole('dialog'), { key: 'Escape' })
  fireEvent.click(phone.getByRole('button', { name: 'Доходы' }))
  expect(phone.getByRole('heading', { name: 'Доход за смену' })).toBeInTheDocument()
  fireEvent.click(phone.getByRole('button', { name: 'Лента заказов' }))
  expect(phone.getByRole('heading', { name: 'Вы не на линии' })).toBeInTheDocument()
  fireEvent.click(phone.getByRole('button', { name: 'Выйти на линию' }))
  expect(phone.queryByRole('heading', { name: 'Вы не на линии' })).not.toBeInTheDocument()
  expect(phone.getAllByRole('article').length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button', { name: 'Начать заново' }))
  expect(phone.getByRole('heading', { name: 'Вы не на линии' })).toBeInTheDocument()
})
