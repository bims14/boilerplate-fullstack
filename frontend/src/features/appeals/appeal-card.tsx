import { ArrowLeft, Check, Download, FileText, Play, X } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'
import { useCanAccess } from '@/features/auth/permissions'
import { authorizedFetch } from '@/shared/api/client'
import type { Appeal } from '@/shared/api/types'
import { useJob } from '@/shared/hooks/use-job'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Textarea } from '@/shared/ui/input'
import { ErrorState, LoadingState, PageHeader } from '@/shared/ui/states'
import {
  useAppeal,
  useAppealTraces,
  useDecideAppeal,
  useExportAppeal,
  useProcessAppeal,
  useUpdateAppeal,
} from './api'
import { statusLabel, statusVariant } from './appeals-page'

const stageLabel: Record<string, string> = {
  classifier: 'Classifier',
  extractor: 'Extractor',
  legal_researcher: 'LegalResearcher',
  writer: 'Writer',
  reviewer: 'Reviewer',
}

function Pipeline({ appeal }: { appeal: Appeal }) {
  if (appeal.pipeline.length === 0) return null
  return (
    <section className="rounded-lg border p-4">
      <h2 className="mb-3 font-semibold">Конвейер суб-агентов</h2>
      <ol className="grid gap-2">
        {appeal.pipeline.map((s) => (
          <li key={s.name} className="flex items-start gap-3 text-sm">
            <Badge
              variant={s.status === 'ok' ? 'success' : s.status === 'failed' ? 'destructive' : 'secondary'}
            >
              {stageLabel[s.name] ?? s.name}
            </Badge>
            <span className="flex-1 text-muted-foreground">{s.summary}</span>
            <span className="whitespace-nowrap text-xs text-muted-foreground">
              {(s.duration_ms / 1000).toFixed(1)}с · {s.input_tokens + s.output_tokens} ток · $
              {s.cost_usd.toFixed(4)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}

function LawRefs({ appeal }: { appeal: Appeal }) {
  if (appeal.law_refs.length === 0) return null
  return (
    <section className="rounded-lg border p-4">
      <h2 className="mb-3 font-semibold">Нормативные основания</h2>
      <ol className="grid gap-3">
        {appeal.law_refs.map((r, i) => (
          <li key={r.chunk_id} className="text-sm">
            <p className="font-medium">
              [{i + 1}] {r.document_name}{' '}
              <span className="text-xs text-muted-foreground">(релевантность {r.score.toFixed(2)})</span>
            </p>
            <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{r.content}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}

async function downloadFile(fileId: string, name: string) {
  const res = await authorizedFetch(`/files/${fileId}/content`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

function Traces({ id, open }: { id: string | undefined; open: boolean }) {
  const traces = useAppealTraces(id, open)
  if (!open) return null
  return (
    <section className="rounded-lg border p-4">
      <h2 className="mb-3 font-semibold">LLM-трейсы (observability)</h2>
      {traces.isPending ? (
        <p className="text-sm text-muted-foreground">Загрузка…</p>
      ) : !traces.data || traces.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">Трейсов пока нет.</p>
      ) : (
        <div className="grid gap-2">
          {traces.data.map((t) => (
            <details key={t.id} className="rounded border p-2 text-sm">
              <summary className="cursor-pointer font-medium">
                {t.name} · {t.model} · {t.input_tokens + t.output_tokens} ток · ${t.cost_usd.toFixed(4)} ·{' '}
                {t.latency_ms} мс
              </summary>
              <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">Вход: {t.input}</p>
              <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">Выход: {t.output}</p>
            </details>
          ))}
        </div>
      )}
    </section>
  )
}

export default function AppealCard() {
  const { id } = useParams<{ id: string }>()
  const appeal = useAppeal(id)
  const process = useProcessAppeal()
  const decide = useDecideAppeal()
  const update = useUpdateAppeal()
  const exportPdf = useExportAppeal()
  const [jobId, setJobId] = useState<string | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [showTraces, setShowTraces] = useState(false)
  const job = useJob(jobId)
  const a = appeal.data
  const canProcess = useCanAccess('appeals:process', a?.owner_id)
  const canApprove = useCanAccess('appeals:approve', a?.owner_id)
  const canWrite = useCanAccess('appeals:write', a?.owner_id)

  if (appeal.isPending) return <LoadingState />
  if (appeal.isError || !a) return <ErrorState error={appeal.error} onRetry={() => appeal.refetch()} />
  const editable = a.status === 'review' || a.status === 'needs_human'
  const draftValue = draft ?? a.draft

  const run = async () => {
    try {
      const j = await process.mutateAsync(a.id)
      setJobId(j.id)
      toast.success('Обработка запущена')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось запустить обработку')
    }
  }
  const decideOn = async (approve: boolean) => {
    try {
      if (approve && draft !== null && draft !== a.draft) await update.mutateAsync({ id: a.id, draft })
      await decide.mutateAsync({ id: a.id, approve })
      toast.success(approve ? 'Ответ утверждён' : 'Ответ отклонён')
      setDraft(null)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Ошибка')
    }
  }
  const exportNow = async () => {
    try {
      const f = await exportPdf.mutateAsync(a.id)
      await downloadFile(f.id, f.original_name)
      toast.success('PDF сформирован')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось экспортировать')
    }
  }

  return (
    <>
      <PageHeader
        title={`Обращение ${a.id.slice(0, 8)}`}
        description={
          a.category
            ? `Категория: ${a.category} · уверенность ${(a.confidence * 100).toFixed(0)}%`
            : 'Ещё не классифицировано'
        }
        actions={
          <Button asChild variant="outline">
            <Link to="/appeals">
              <ArrowLeft /> К списку
            </Link>
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Badge variant={statusVariant[a.status]}>{statusLabel[a.status]}</Badge>
        {a.processing_ms > 0 && (
          <span className="text-sm text-muted-foreground">
            Обработка: {(a.processing_ms / 1000 / 60).toFixed(1)} мин · ${a.cost_usd.toFixed(4)} ·{' '}
            {a.input_tokens + a.output_tokens} токенов
          </span>
        )}
      </div>

      {a.status === 'processing' && (
        <div className="mb-4 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          Агент обрабатывает обращение… {job.data?.message ?? ''} {job.data ? `(${job.data.progress}%)` : ''}
        </div>
      )}
      {a.error && (
        <div className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          {a.error}
        </div>
      )}

      <div className="grid gap-4">
        <section className="rounded-lg border p-4">
          <h2 className="mb-2 flex items-center gap-2 font-semibold">
            <FileText className="size-4" /> Текст обращения (обезличен)
          </h2>
          <p className="whitespace-pre-wrap text-sm text-muted-foreground">{a.masked_text}</p>
        </section>

        <Pipeline appeal={a} />
        <LawRefs appeal={a} />
        <Traces id={id} open={showTraces} />

        {(a.draft || editable) && (
          <section className="rounded-lg border p-4">
            <h2 className="mb-2 font-semibold">Черновик ответа</h2>
            {editable && canWrite ? (
              <Textarea
                rows={10}
                value={draftValue}
                onChange={(e) => setDraft(e.target.value)}
                aria-label="Черновик ответа"
              />
            ) : (
              <p className="whitespace-pre-wrap text-sm">{a.approved_text || a.draft}</p>
            )}
          </section>
        )}

        <div className="flex flex-wrap gap-2">
          {canProcess && ['new', 'failed', 'rejected', 'needs_human'].includes(a.status) && (
            <Button disabled={process.isPending} onClick={() => void run()}>
              <Play /> {a.status === 'new' ? 'Обработать агентом' : 'Переобработать'}
            </Button>
          )}
          {canApprove && a.status === 'review' && (
            <>
              <Button disabled={decide.isPending} onClick={() => void decideOn(true)}>
                <Check /> Утвердить
              </Button>
              <Button variant="outline" disabled={decide.isPending} onClick={() => void decideOn(false)}>
                <X /> Отклонить
              </Button>
            </>
          )}
          {canApprove && a.status === 'approved' && (
            <Button disabled={exportPdf.isPending} onClick={() => void exportNow()}>
              <Download /> Скачать PDF
            </Button>
          )}
          {canWrite && editable && draft !== null && draft !== a.draft && (
            <Button
              variant="outline"
              disabled={update.isPending}
              onClick={() => update.mutate({ id: a.id, draft })}
            >
              Сохранить правки
            </Button>
          )}
          <Button variant="ghost" onClick={() => setShowTraces((v) => !v)}>
            {showTraces ? 'Скрыть трейсы' : 'LLM-трейсы'}
          </Button>
        </div>
      </div>
    </>
  )
}
