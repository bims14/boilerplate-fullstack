import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExperimentApp } from './App'
import { evaluateShift, type TrialRequest } from './comparison'
import type { Scenario } from './engine'

const shifts = ['1', '2', '3'].map((id) => ({
  id, driver: '42', start: `2025-12-0${id} 00:00:00`, end: `2025-12-0${id} 00:02:00`, rides: 0, earnings: 0,
}))
const scenario: Scenario = {
  shift: shifts[0], duration: 120, initialZone: '1', initialZoneAt: 0, radius: 10,
  bids: [], snapshots: [], demand: [], sources: [], excludedZones: 0,
  zones: ['1', '2'], distances: { '1:1': 0, '2:2': 0, '1:2': 1, '2:1': 1 },
  orders: [
    { id: 'near', at: 1, from: '1', to: '2', distance: 2, duration: 30, price: 150 },
    { id: 'better', at: 1, from: '2', to: '1', distance: 2, duration: 30, price: 400 },
  ],
}

function mockCatalog(catalog = shifts) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/shifts')) return Response.json(catalog)
    const id = new URL(url, 'http://test.local').searchParams.get('shift_id')
    if (id === '2') return Response.json({ error: 'Нет начальной зоны' }, { status: 503 })
    return Response.json({ ...scenario, shift: catalog.find((shift) => shift.id === id) })
  }))
}

afterEach(() => vi.unstubAllGlobals())

it('combines the inclusive trip range with ID search and resets the catalog page', async () => {
  mockCatalog(Array.from({ length: 30 }, (_, i) => ({ ...shifts[0], id: String(i + 1), rides: i % 5 })))
  render(<ExperimentApp />)
  const picker = within(await screen.findByRole('region', { name: 'Каталог смен' }))
  const shiftSelect = picker.getByRole('combobox', { name: 'Историческая смена' })
  const from = picker.getByRole('spinbutton', { name: 'Поездок от' })
  const to = picker.getByRole('spinbutton', { name: 'Поездок до' })
  const search = picker.getByRole('searchbox')
  const matchIds = () => within(shiftSelect).getAllByRole<HTMLOptionElement>('option').slice(1).map((o) => o.value)

  fireEvent.click(picker.getByRole('button', { name: 'Вперёд' }))
  expect(matchIds()).toEqual(['26', '27', '28', '29', '30'])
  fireEvent.change(to, { target: { value: '0' } })
  expect(matchIds()).toEqual(['1', '6', '11', '16', '21', '26'])
  fireEvent.change(from, { target: { value: '2' } })
  expect(shiftSelect).toBeDisabled()
  fireEvent.change(to, { target: { value: '2' } })
  expect(matchIds()).toEqual(['3', '8', '13', '18', '23', '28'])
  fireEvent.change(search, { target: { value: '28' } })
  expect(matchIds()).toEqual(['28'])
})

it('shows all three lines and opens the comparison at the first different orders', async () => {
  mockCatalog()
  render(<ExperimentApp />)
  const lanes = await screen.findByRole('region', { name: 'История и две модельные стратегии' })
  for (const title of ['История', 'Ближайший заказ', 'Умная лента']) {
    expect(within(lanes).getByRole('heading', { name: title })).toBeVisible()
  }
  const first = screen.getByRole('region', { name: 'Первое расхождение' })
  fireEvent.click(within(first).getByRole('button', { name: 'Показать первое расхождение' }))
  expect(within(first).getByText('Заказ #near')).toBeVisible()
  expect(within(first).getByText('Заказ #better')).toBeVisible()
  expect(screen.getByRole('slider', { name: 'Время эксперимента' })).toHaveValue('15')
})

it('reports unavailable shifts while keeping the calculated group results', async () => {
  mockCatalog()
  const work = vi.fn((request: TrialRequest) => evaluateShift(request))
  vi.stubGlobal('Worker', class {
    onmessage?: (message: { data: { result: ReturnType<typeof evaluateShift> } }) => void
    postMessage(request: TrialRequest) {
      queueMicrotask(() => this.onmessage?.({ data: { result: work(request) } }))
    }
    terminate() {}
  })
  render(<ExperimentApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Сравнить смены (3)' }))
  const panel = screen.getByRole('region', { name: 'Повторные прогоны' })
  await waitFor(() => expect(within(panel).getByText(/Группа, 2 из 3 смен/)).toBeVisible())
  expect(within(panel).getByText('Смены без результата (1)')).toBeVisible()
  expect(work.mock.calls.map(([request]) => [request.scenario.shift.id, request.repeats])).toEqual([['1', 3], ['3', 3]])
})
