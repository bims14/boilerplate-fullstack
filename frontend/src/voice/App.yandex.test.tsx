import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { VoiceTestPage } from './App'
import { speechDefaults } from './speech'

const yandex = vi.hoisted(() => ({
  status: 'idle' as 'idle' | 'connecting' | 'listening',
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
      processing: false,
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

afterEach(() => {
  localStorage.clear()
  yandex.status = 'idle'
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
  const { rerender } = render(<VoiceTestPage />)
  const phone = within(screen.getByRole('region', { name: 'Эмулятор телефона' }))
  expect(phone.getByRole('button', { name: 'Говорить' })).not.toHaveClass('engaged')
  fireEvent.click(phone.getByRole('button', { name: 'Дима: голосовое управление лентой' }))
  expect(yandex.enabled).toBe(true)
  expect(yandex.connect).toHaveBeenCalledOnce()
  yandex.status = 'connecting'
  rerender(<VoiceTestPage />)
  expect(phone.getByRole('button', { name: 'Говорить' })).toHaveAttribute('aria-busy', 'true')
  expect(phone.getByRole('button', { name: 'Говорить' })).not.toHaveClass('engaged')
  fireEvent.click(phone.getByRole('button', { name: 'Дима: голосовое управление лентой' }))
  expect(yandex.disconnect).toHaveBeenCalledOnce()
  yandex.status = 'listening'
  rerender(<VoiceTestPage />)
  expect(phone.getByRole('button', { name: 'Говорить' })).toHaveClass('engaged')
  expect(phone.getByRole('button', { name: 'Говорить' })).toHaveTextContent(
    'Voice AssistantНажмите, чтобы говорить',
  )
  fireEvent.click(phone.getByRole('button', { name: 'Дима: голосовое управление лентой' }))
  expect(yandex.disconnect).toHaveBeenCalledTimes(2)
  yandex.status = 'idle'
  rerender(<VoiceTestPage />)
  expect(phone.getByRole('button', { name: 'Говорить' })).not.toHaveClass('engaged')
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
    const { rerender } = render(<VoiceTestPage />)
    fireEvent.click(screen.getByRole('button', { name: button }))
    expect(screen.getByRole('heading', { name: 'Заказ #1-1003' })).toBeInTheDocument()
    expect(yandex.speakOffer).toHaveBeenCalledOnce()
    expect(yandex.speakOffer).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ orderId: '1-1003', generation: 0, revision: 0 }),
    )
    expect(yandex.speech.speak).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Добавить заказ' }))
    rerender(<VoiceTestPage />)
    expect(yandex.speakOffer).toHaveBeenCalledOnce()
    expect(yandex.speech.speak).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Пропустить заказ' }))
    expect(yandex.speech.speak).toHaveBeenCalledOnce()
    expect(yandex.speech.speak).toHaveBeenCalledWith('Заказ пропущен.', expect.any(Object))
    fireEvent.click(screen.getByRole('button', { name: button }))
    expect(yandex.speakOffer).toHaveBeenCalledTimes(2)
    expect(yandex.speech.speak).toHaveBeenCalledOnce()
  },
)
