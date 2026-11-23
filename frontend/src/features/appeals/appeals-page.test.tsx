import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { renderApp, signIn } from '@/test/render'
import { API, makeUser, server } from '@/test/server'
import type { Appeal } from '@/shared/api/types'

const me = makeUser(['appeals:read', 'appeals:write', 'appeals:process', 'appeals:approve'])
const ID = '00000000-0000-4000-8000-000000000001'

function appeal(over: Partial<Appeal> = {}): Appeal {
  return {
    id: ID,
    owner_id: me.id,
    status: 'review',
    masked_text: 'жалоба на жкх [ФИО_1]',
    category: 'zhkh',
    confidence: 0.95,
    entities: { услуга: 'ЖКХ' },
    law_refs: [
      {
        document_id: '00000000-0000-4000-8000-00000000000a',
        document_name: 'Закон о ЖКХ',
        chunk_id: '00000000-0000-4000-8000-00000000000b',
        snippet: 'ст.1',
        score: 0.9,
        content: 'Статья 1. Порядок предоставления услуг ЖКХ.',
      },
    ],
    draft: 'Уважаемый [ФИО_1]! Сообщаем [1].',
    approved_text: '',
    pipeline: [
      { name: 'classifier', status: 'ok', summary: 'ЖКХ (0.95)', duration_ms: 100, input_tokens: 10, output_tokens: 5, cost_usd: 0.001 },
      { name: 'legal_researcher', status: 'ok', summary: '1 оснований', duration_ms: 200, input_tokens: 20, output_tokens: 8, cost_usd: 0.002 },
    ],
    cost_usd: 0.003,
    input_tokens: 30,
    output_tokens: 13,
    processing_ms: 1500,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  }
}

describe('appeals list', () => {
  it('lists appeals with status badges', async () => {
    signIn(me)
    server.use(
      http.get(`${API}/appeals`, () =>
        HttpResponse.json({ items: [appeal()], meta: { page: 1, per_page: 10, total: 1 } }),
      ),
    )
    renderApp('/appeals')
    expect(await screen.findByText('жалоба на жкх [ФИО_1]')).toBeInTheDocument()
    expect(within(screen.getByRole('table')).getByText('На проверке')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Загрузить/ })).toBeInTheDocument()
  })

  it('hides write controls without appeals:write', async () => {
    signIn(makeUser(['appeals:read']))
    server.use(
      http.get(`${API}/appeals`, () =>
        HttpResponse.json({ items: [appeal()], meta: { page: 1, per_page: 10, total: 1 } }),
      ),
    )
    renderApp('/appeals')
    expect(await screen.findByText('жалоба на жкх [ФИО_1]')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Загрузить/ })).not.toBeInTheDocument()
  })

  it('validates the create dialog before calling the API', async () => {
    signIn(me)
    server.use(
      http.get(`${API}/appeals`, () => HttpResponse.json({ items: [], meta: { page: 1, per_page: 10, total: 0 } })),
    )
    renderApp('/appeals')
    await userEvent.click(await screen.findByRole('button', { name: /Загрузить/ }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    expect(await screen.findByText('Введите текст обращения или выберите файл')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('appeal card', () => {
  it('shows the sub-agent pipeline, law refs and approves the draft', async () => {
    signIn(me)
    let current = appeal()
    server.use(
      http.get(`${API}/appeals/:id`, () => HttpResponse.json(current)),
      http.post(`${API}/appeals/:id/approve`, () => {
        current = { ...current, status: 'approved', approved_text: current.draft }
        return HttpResponse.json(current)
      }),
    )
    renderApp(`/appeals/${ID}`)
    expect(await screen.findByText('Конвейер суб-агентов')).toBeInTheDocument()
    expect(screen.getByText('Classifier')).toBeInTheDocument()
    expect(screen.getByText('LegalResearcher')).toBeInTheDocument()
    expect(screen.getByText(/Закон о ЖКХ/)).toBeInTheDocument()
    expect(screen.getByText(/Статья 1\. Порядок/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Утвердить/ }))
    expect(await screen.findByText('Ответ утверждён')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: /Скачать PDF/ })).toBeInTheDocument())
  })

  it('offers processing for a new appeal', async () => {
    signIn(me)
    server.use(
      http.get(`${API}/appeals/:id`, () => HttpResponse.json(appeal({ status: 'new', draft: '', pipeline: [], law_refs: [] }))),
      http.post(`${API}/appeals/:id/process`, () =>
        HttpResponse.json({ id: 'job-1', type: 'appeal.process', status: 'queued', progress: 0 }, { status: 202 }),
      ),
      http.get(`${API}/jobs/job-1`, () =>
        HttpResponse.json({ id: 'job-1', type: 'appeal.process', status: 'running', progress: 45, message: 'LegalResearcher' }),
      ),
    )
    renderApp(`/appeals/${ID}`)
    const btn = await screen.findByRole('button', { name: /Обработать агентом/ })
    await userEvent.click(btn)
    expect(await screen.findByText('Обработка запущена')).toBeInTheDocument()
  })

  it('renders LLM traces with snake_case fields', async () => {
    signIn(me)
    server.use(
      http.get(`${API}/appeals/:id`, () => HttpResponse.json(appeal())),
      http.get(`${API}/appeals/:id/traces`, () =>
        HttpResponse.json([
          {
            id: '00000000-0000-4000-8000-00000000000c',
            trace_id: ID,
            name: 'appeal:generate',
            model: 'deepseek',
            kind: 'generate',
            input_tokens: 10,
            output_tokens: 5,
            cost_usd: 0.0012,
            latency_ms: 120,
            input: 'жалоба',
            output: 'ответ',
            created_at: '2026-01-01T00:00:00Z',
          },
        ]),
      ),
    )
    renderApp(`/appeals/${ID}`)
    await userEvent.click(await screen.findByRole('button', { name: 'LLM-трейсы' }))
    expect(await screen.findByText(/appeal:generate/)).toBeInTheDocument()
    expect(screen.getByText(/\$0\.0012/)).toBeInTheDocument()
    expect(screen.getByText(/120 мс/)).toBeInTheDocument()
  })
})

describe('appeals delete gate', () => {
  it('shows delete only with appeals:write on own appeals', async () => {
    signIn(makeUser(['appeals:read']))
    server.use(
      http.get(`${API}/appeals`, () =>
        HttpResponse.json({ items: [appeal()], meta: { page: 1, per_page: 10, total: 1 } }),
      ),
    )
    renderApp('/appeals')
    expect(await screen.findByText('жалоба на жкх [ФИО_1]')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Удалить обращение' })).not.toBeInTheDocument()
  })
})
