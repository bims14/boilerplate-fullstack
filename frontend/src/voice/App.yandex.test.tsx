import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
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

import { importVoiceScenarios, type VoiceScenario } from './importScenario'

const yandex = vi.hoisted(() => ({
  status: 'idle' as 'idle' | 'connecting' | 'listening',
  processing: false,
  inputSpeaking: false,
  enabled: false,
  connect: vi.fn(async () => {}),
  disconnect: vi.fn(),
  speakOffer: vi.fn(),
  speech: {
    error: '',
    speaking: false,
    latency: null,
    preparing: 0,
    speak: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    duck: vi.fn(),
    prewarm: vi.fn(),
    cancelPrewarm: vi.fn(),
    isAssistantTranscript: () => false,
  },
}))
vi.mock('./useYandexVoice', () => ({
  useYandexVoice: (options: { enabled: boolean }) => {
    yandex.enabled = options.enabled
    return {
      status: yandex.status,
      connect: yandex.connect,
      disconnect: yandex.disconnect,
      processing: yandex.processing,
      inputSpeaking: yandex.inputSpeaking,
      speakOffer: yandex.speakOffer,
      speech: yandex.speech,
    }
  },
}))
vi.mock('./useVADRecognition', () => ({
  useVADRecognition: () => ({
    supported: true,
    status: 'idle',
    error: '',
    interim: '',
    stop: vi.fn(),
    start: vi.fn(),
  }),
}))
vi.mock('./useRecognition', () => ({
  useRecognition: () => ({ supported: true, status: 'idle', error: '', stop: vi.fn(), start: vi.fn() }),
}))
vi.mock('./useSpeech', () => ({ useSpeech: () => yandex.speech }))

function shortScenario() {
  return importVoiceScenarios({
    'orders.csv':
      'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,cancel_ts\nsoon,2025-12-01 00:00:00,1,2,1000,120,900,',
    'feed_snapshots.csv':
      'shift_id,driver_id,ts,driver_zone,order_ids,pickup_m\n1,1,2025-12-01 00:00:00,1,soon,1000\n1,1,2025-12-01 00:00:02,1,,',
    'smart_notifications.csv':
      'shift_id,driver_id,order_id,sent_ts,price,pickup_m\n1,1,soon,2025-12-01 00:00:00,900,1000',
  })[0]
}
let nextUploadedScenario: VoiceScenario | undefined
vi.mock('./ScenarioUpload', () => ({
  ScenarioUpload: ({ onLoad }: { onLoad: (scenario: VoiceScenario) => void }) => (
    <button onClick={() => onLoad(nextUploadedScenario ?? shortScenario())}>
      Загрузить короткий сценарий
    </button>
  ),
}))

afterEach(() => {
  nextUploadedScenario = undefined
  localStorage.clear()
  yandex.status = 'idle'
  yandex.processing = false
  yandex.inputSpeaking = false
  yandex.speech.speaking = false
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('connects and disconnects Yandex from the phone and reflects provider readiness instead of preferences', () => {
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({
      ...speechDefaults,
      engine: 'yandex',
      enabled: false,
      voiceControl: false,
      wakeWordEnabled: false,
    }),
  )
  const { rerender } = renderOnlinePage(<VoiceTestPage />)
  const phone = within(screen.getByRole('region', { name: 'Эмулятор телефона' }))
  expect(phone.getByRole('button', { name: 'Подключить Яндекс' })).not.toHaveClass('engaged')
  fireEvent.click(phone.getByRole('button', { name: 'Дима: голосовое управление лентой' }))
  expect(yandex.enabled).toBe(true)
  expect(yandex.connect).toHaveBeenCalledOnce()
  yandex.status = 'connecting'
  rerender(<VoiceTestPage />)
  expect(phone.getByRole('button', { name: 'Подключаю Яндекс' })).toHaveAttribute('aria-busy', 'true')
  expect(phone.getByRole('button', { name: 'Подключаю Яндекс' })).toHaveClass('engaged')
  fireEvent.click(phone.getByRole('button', { name: 'Дима: голосовое управление лентой' }))
  expect(yandex.disconnect).toHaveBeenCalledOnce()
  yandex.status = 'listening'
  rerender(<VoiceTestPage />)
  expect(phone.getByRole('button', { name: 'Говорить' })).toHaveClass('engaged')
  expect(phone.getByRole('button', { name: 'Говорить' })).toHaveTextContent('Слушаю')
  fireEvent.click(phone.getByRole('button', { name: 'Отмена' }))
  expect(yandex.disconnect).toHaveBeenCalledTimes(2)
  yandex.status = 'idle'
  rerender(<VoiceTestPage />)
  expect(phone.getByRole('button', { name: 'Подключить Яндекс' })).not.toHaveClass('engaged')
  expect(phone.getByRole('button', { name: 'Дима: голосовое управление лентой' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
})

it.each(['Заказ рядом', 'Очень выгодный заказ'])(
  'announces %s once through the offer channel even when the feed changes',
  (button) => {
    localStorage.setItem(
      'drivee.speech.v1',
      JSON.stringify({ ...speechDefaults, engine: 'yandex', enabled: true }),
    )
    yandex.status = 'listening'
    const { rerender } = renderOnlinePage(<VoiceTestPage />)
    fireEvent.click(screen.getByRole('button', { name: button }))
    if (button === 'Заказ рядом') expect(screen.getByRole('dialog')).toBeInTheDocument()
    else {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByText(/Дима рекомендует этот заказ/)).toBeInTheDocument()
    }
    expect(yandex.speakOffer).toHaveBeenCalledTimes(button === 'Заказ рядом' ? 0 : 1)
    if (button !== 'Заказ рядом')
      expect(yandex.speakOffer).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ orderId: '1-1003', generation: 0, revision: 0 }),
      )
    expect(yandex.speech.speak).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Добавить заказ' }))
    rerender(<VoiceTestPage />)
    expect(yandex.speakOffer).toHaveBeenCalledTimes(button === 'Заказ рядом' ? 0 : 1)
    expect(yandex.speech.speak).not.toHaveBeenCalled()
    fireEvent.click(
      screen.getByRole('button', { name: button === 'Заказ рядом' ? 'Пропустить заказ' : 'Пропусти' }),
    )
    expect(yandex.speech.speak).toHaveBeenCalledOnce()
    expect(yandex.speech.speak).toHaveBeenCalledWith(
      expect.stringMatching(/Заказ .*пропущен\./),
      expect.any(Object),
    )
    fireEvent.click(screen.getByRole('button', { name: button }))
    expect(yandex.speakOffer).toHaveBeenCalledTimes(button === 'Заказ рядом' ? 0 : 2)
    expect(yandex.speech.speak).toHaveBeenCalledOnce()
  },
)

it('maps live Yandex speech and STT to the listening and evaluating designs', () => {
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ ...speechDefaults, engine: 'yandex', enabled: true }),
  )
  yandex.status = 'listening'
  const { rerender } = renderOnlinePage(<VoiceTestPage />)
  const phone = within(screen.getByRole('region', { name: 'Эмулятор телефона' }))
  expect(phone.getByText('Слушаю')).toBeInTheDocument()
  yandex.processing = true
  yandex.inputSpeaking = true
  rerender(<VoiceTestPage />)
  expect(phone.getByText('Слушаю')).toBeInTheDocument()
  expect(phone.queryByText('Проверяю заказы')).not.toBeInTheDocument()
  yandex.inputSpeaking = false
  rerender(<VoiceTestPage />)
  expect(phone.getByText('Проверяю заказы')).toBeInTheDocument()
  expect(phone.queryByText('Слушаю')).not.toBeInTheDocument()
})

it('keeps nearby notifications silent through feed updates and expiry when the economics are unprofitable', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ ...speechDefaults, engine: 'yandex', enabled: true }),
  )
  localStorage.setItem('drivee.pricing.v1', JSON.stringify({ costPerKm: 1000, commission: 0.1 }))
  yandex.status = 'listening'
  const { rerender, unmount } = renderOnlinePage(<VoiceTestPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Заказ рядом' }))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  for (let i = 0; i < 3; i++) {
    fireEvent.click(screen.getByRole('button', { name: 'Добавить заказ' }))
    rerender(<VoiceTestPage />)
  }
  expect(yandex.speakOffer).not.toHaveBeenCalled()
  expect(yandex.speech.speak).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Запустить поток' }))
  // Expiry must not turn the old offer log into an unsolicited command reply.
  for (let i = 0; i < 12; i++) act(() => vi.advanceTimersByTime(1000))
  expect(yandex.speakOffer).not.toHaveBeenCalled()
  expect(yandex.speech.speak).not.toHaveBeenCalled()
  expect(yandex.disconnect).not.toHaveBeenCalled()
  unmount()
  vi.useRealTimers()
})

it('silently loads CSV replay and expires the recommendation while the driver speaks', () => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ ...speechDefaults, engine: 'yandex', enabled: true }),
  )
  yandex.status = 'listening'
  const { rerender, unmount } = renderOnlinePage(<VoiceTestPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Загрузить короткий сценарий' }))
  expect(yandex.speech.speak).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Запустить поток' }))
  act(() => vi.advanceTimersByTime(1000))
  expect(yandex.speakOffer).toHaveBeenCalledOnce()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  const clock = document.querySelector('.voice-test-clock')!
  const before = clock.textContent
  yandex.inputSpeaking = true
  rerender(<VoiceTestPage />)
  for (let i = 0; i < 20; i++) act(() => vi.advanceTimersByTime(1000))
  expect(clock.textContent).not.toBe(before)
  expect(clock).not.toHaveTextContent('время сценария на паузе')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(yandex.speech.stop).toHaveBeenCalled()
  unmount()
})

it.each([50, 950])('voices an incoming CSV popup only when its %s ruble fare is profitable', (price) => {
  vi.useFakeTimers()
  localStorage.setItem(
    'drivee.speech.v1',
    JSON.stringify({ ...speechDefaults, engine: 'yandex', enabled: true }),
  )
  localStorage.setItem('drivee.pricing.v1', JSON.stringify({ costPerKm: 100, commission: 0.1 }))
  yandex.status = 'listening'
  const { unmount } = renderOnlinePage(<VoiceTestPage />)
  const scenario = shortScenario()
  scenario.orders[0].price = price
  scenario.frames[0].orders[0].price = price
  scenario.notifications[0].price = price
  // Use the existing importer mock to provide each scenario without file I/O.
  nextUploadedScenario = scenario
  fireEvent.click(screen.getByRole('button', { name: 'Загрузить короткий сценарий' }))
  fireEvent.click(screen.getByRole('button', { name: 'Запустить поток' }))
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(yandex.speakOffer).toHaveBeenCalledTimes(price === 950 ? 1 : 0)
  expect(yandex.speech.speak).not.toHaveBeenCalled()
  unmount()
})
