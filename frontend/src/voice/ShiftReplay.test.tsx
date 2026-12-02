import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { VoiceShiftReplay } from './ShiftReplay'
import type { ReplayView } from './shiftReplayApi'

afterEach(() => vi.unstubAllGlobals())

it('plays the imported shift on the phone and sends decisions and speech timestamps to the server', async () => {
  const view: ReplayView = {
    shift_id: '42',
    ts: '2025-12-01 10:00:00',
    started: false,
    finished: false,
    settings: { smart_feed_enabled: false, voice_enabled: false, min_price: 0, max_pickup_m: 0 },
    feed: [],
    notifications: [],
    decisions: {},
  }
  const reply = { id: 'order-101', text: 'Советую взять заказ №101.', action: 'recommend', order_id: 101 }
  const request = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost')
    expect(new Headers(init?.headers).has('Authorization')).toBe(false)
    expect(init?.credentials).toBe('include')
    switch (url.pathname.replace('/api/v1/drivee/replay/shifts', '')) {
      case '/':
        expect(init?.method).toBe('POST')
        expect(Array.from((init?.body as FormData).keys())).toEqual([
          'orders', 'feed_snapshots', 'smart_notifications',
        ])
        return Response.json({ id: 'test-session' })
      case '/test-session/settings':
        expect(JSON.parse(String(init?.body))).toEqual({ smart_feed_enabled: true, voice_enabled: true })
        view.settings = { ...view.settings, smart_feed_enabled: true, voice_enabled: true }
        return Response.json(view.settings)
      case '/test-session/start':
        view.started = true
        view.feed = [{
          order_id: 101, from_zone: '1', to_zone: '2', passenger_price: 300, pickup_m: 500,
          trip_distance_m: 4000, trip_duration_s: 720,
          suggested_bid: 320, rub_per_hour: 1200, matches_filters: true,
        }]
        view.notifications = [
          view.feed[0],
          { ...view.feed[0], order_id: 102, passenger_price: 280, rub_per_hour: 1500 },
        ]
        return Response.json(view)
      case '/test-session/':
        return Response.json(view)
      case '/test-session/next':
        return Response.json(reply)
      case '/test-session/utterances/order-101/played':
        expect(JSON.parse(String(init?.body)).started_at).toBeTruthy()
        return Response.json(reply)
      case '/test-session/decisions':
        expect(JSON.parse(String(init?.body))).toEqual({ order_id: 101, action: 'accept' })
        view.decisions['101'] = { action: 'bid', bid: 300 }
        return Response.json(view.decisions['101'])
      case '/test-session/finish':
        view.finished = true
        return Response.json(view)
      default:
        throw new Error('Unexpected request ' + url.pathname)
    }
  })
  let audio: SpeechSynthesisUtterance | undefined
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    constructor(readonly text: string) {}
  })
  vi.stubGlobal('speechSynthesis', {
    resume: vi.fn(),
    cancel: vi.fn(),
    speak: (utterance: SpeechSynthesisUtterance) => { audio = utterance },
  })

  render(<VoiceShiftReplay />)
  expect(screen.queryByRole('button', { name: 'Войти' })).not.toBeInTheDocument()
  const upload = screen.getByRole('button', { name: 'Загрузить' })
  // FormData in jsdom uses the real FileList behind a file input, so inject the
  // selected files at submission rather than depending on its picker implementation.
  const selection = ['smart_notifications.csv', 'orders.csv', 'feed_snapshots.csv']
  const realFormData = FormData
  vi.stubGlobal('FormData', class extends realFormData {
    constructor(form?: HTMLFormElement) {
      super(form)
      if (form?.elements.namedItem('files')) {
        this.delete('files')
        for (const name of selection) this.append('files', new File(['test'], name))
      }
    }
  })
  fireEvent.submit(upload.closest('form')!)
  const start = await screen.findByRole('button', { name: 'Запустить смену' })
  expect(screen.queryByLabelText(/минимальная цена|максимальная подача/i)).not.toBeInTheDocument()
  await waitFor(() => expect(start).toBeEnabled())
  fireEvent.click(start)
  await waitFor(() => expect(audio?.text).toBe(reply.text))
  const phone = within(screen.getByRole('region', { name: 'Эмулятор телефона' }))
  expect(phone.getAllByRole('button', { name: /Открыть заказ \d+/ }).map((button) => button.getAttribute('aria-label')))
    .toEqual(['Открыть заказ 102', 'Открыть заказ 101'])
  expect(phone.getAllByText('Смарт-уведомление')).toHaveLength(2)
  expect(within(phone.getByRole('button', { name: 'Открыть заказ 102' })).getByText(/1\s500 ₽\/ч/)).toBeVisible()
  expect(phone.getByText('Выгодно')).toBeVisible()
  const playedPath = '/api/v1/drivee/replay/shifts/test-session/utterances/order-101/played'
  expect(request.mock.calls.some(([url]) => url.endsWith(playedPath))).toBe(false)
  const audioEvent = new Event('start') as SpeechSynthesisEvent
  act(() => {
    audio?.onstart?.call(audio, audioEvent)
    audio?.onend?.call(audio, audioEvent)
  })
  const finish = screen.getByRole('button', { name: 'Завершить смену' })
  await waitFor(() => expect(finish).toBeEnabled())
  expect(request.mock.calls.filter(([url]) => url.endsWith(playedPath))).toHaveLength(1)
  fireEvent.click(phone.getByRole('button', { name: 'Открыть заказ 101' }))
  const dialog = within(phone.getByRole('dialog'))
  fireEvent.click(dialog.getByRole('button', { name: 'Принять за 300 ₽' }))
  await waitFor(() => expect(phone.queryByRole('button', { name: 'Открыть заказ 101' })).not.toBeInTheDocument())
  await waitFor(() => expect(finish).toBeEnabled())
  fireEvent.click(finish)
  expect(await screen.findByRole('button', { name: 'Скачать log.csv' })).toBeVisible()
})
