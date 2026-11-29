import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { VoiceLogs } from './Logs'
import { initialPhone, phoneReducer } from './model'
it('filters and searches diagnostic events while keeping the export action available', () => {
  const state = phoneReducer(initialPhone(), {
    type: 'diagnostic',
    text: 'Микрофон отключён',
    details: { source: 'recognition' },
  })
  const download = vi.fn()
  render(<VoiceLogs state={state} p95={15} samples={3} speechLatency={100} onDownload={download} />)
  expect(screen.getByText('Новый заказ #1-1001 · 250 ₽')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Тип события'), { target: { value: 'diagnostic' } })
  expect(screen.queryByText('Новый заказ #1-1001 · 250 ₽')).not.toBeInTheDocument()
  expect(screen.getByText('Микрофон отключён')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по журналу' }), {
    target: { value: 'recognition' },
  })
  expect(screen.getByText('Микрофон отключён')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по журналу' }), {
    target: { value: 'неизвестная ошибка' },
  })
  expect(screen.getByText('Событий по выбранным условиям пока нет.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Скачать логи (JSON)' }))
  expect(download).toHaveBeenCalledOnce()
})
