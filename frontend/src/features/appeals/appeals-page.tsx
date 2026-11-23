import { FileUp, Plus, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Can, useCan } from '@/features/auth/permissions'
import { useAuthStore } from '@/features/auth/store'
import type { Appeal, AppealStatus } from '@/shared/api/types'
import { formatDateTime } from '@/shared/lib/utils'
import { Badge, type BadgeVariant } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui/dialog'
import { Input, Select, Textarea } from '@/shared/ui/input'
import { Field } from '@/shared/ui/label'
import { EmptyState, ErrorState, LoadingState, PageHeader, Pagination } from '@/shared/ui/states'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import {
  useAppealStats,
  useAppeals,
  useCreateAppeal,
  useDeleteAppeal,
  useUploadAppealFile,
  type AppealFilters,
} from './api'

export const statusLabel: Record<AppealStatus, string> = {
  new: 'Новое',
  processing: 'Обработка',
  review: 'На проверке',
  approved: 'Утверждено',
  rejected: 'Отклонено',
  needs_human: 'Нужен человек',
  failed: 'Ошибка',
}
export const statusVariant: Record<AppealStatus, BadgeVariant> = {
  new: 'secondary',
  processing: 'warning',
  review: 'warning',
  approved: 'success',
  rejected: 'destructive',
  needs_human: 'destructive',
  failed: 'destructive',
}

function CreateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateAppeal()
  const upload = useUploadAppealFile()
  const [text, setText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const busy = create.isPending || upload.isPending

  const submit = async () => {
    try {
      let fileId: string | undefined
      if (file) {
        const meta = await upload.mutateAsync(file)
        fileId = meta.id
      }
      if (!fileId && !text.trim()) {
        toast.error('Введите текст обращения или выберите файл')
        return
      }
      const a = await create.mutateAsync(fileId ? { file_id: fileId } : { text })
      toast.success('Обращение загружено')
      onClose()
      setText('')
      setFile(null)
      window.location.assign(`/appeals/${a.id}`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось создать обращение')
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Новое обращение</DialogTitle>
          <DialogDescription>
            Вставьте текст или загрузите PDF/TXT. Персональные данные обезличиваются до обработки агентом.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field label="Текст обращения" htmlFor="appeal-text">
            <Textarea
              id="appeal-text"
              rows={6}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Прошу разобраться с начислениями за ЖКХ…"
            />
          </Field>
          <div className="flex items-center gap-2">
            <input
              ref={fileInput}
              type="file"
              accept=".pdf,.txt,.md"
              className="hidden"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <Button type="button" variant="outline" onClick={() => fileInput.current?.click()}>
              <FileUp /> Выбрать файл
            </Button>
            {file && <span className="text-sm text-muted-foreground">{file.name}</span>}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button type="button" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Загрузка…' : 'Создать'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function StatsPanel({ scope }: { scope: 'mine' | 'all' }) {
  const stats = useAppealStats(scope)
  if (stats.isPending || stats.isError || !stats.data) return null
  const s = stats.data
  const cards = [
    { label: 'Всего', value: String(s.total) },
    { label: 'На проверке', value: String(s.review) },
    { label: 'Утверждено', value: String(s.approved) },
    { label: 'Нужен человек', value: String(s.needs_human) },
    { label: 'Ср. время', value: `${(s.avg_processing_ms / 1000 / 60).toFixed(1)} мин` },
    { label: 'Ср. стоимость', value: `$${s.avg_cost_usd.toFixed(4)}` },
    { label: 'Cache hit', value: `${Math.round(s.cache_hit_rate * 100)}%` },
  ]
  return (
    <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
      {cards.map((c) => (
        <div key={c.label} className="rounded-lg border p-3">
          <p className="text-xs text-muted-foreground">{c.label}</p>
          <p className="text-lg font-semibold">{c.value}</p>
        </div>
      ))}
    </div>
  )
}

function RowActions({ appeal }: { appeal: Appeal }) {
  const canWritePerm = useCan('appeals:write')
  const canWriteAny = useCan('appeals:write:any')
  const userId = useAuthStore((s) => s.user?.id)
  const remove = useDeleteAppeal()
  const canWrite = canWritePerm && (canWriteAny || appeal.owner_id === userId)
  if (!canWrite) return null
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Удалить обращение"
      disabled={remove.isPending}
      onClick={() => {
        if (confirm('Удалить обращение?'))
          remove.mutate(appeal.id, { onSuccess: () => toast.success('Обращение удалено') })
      }}
    >
      <Trash2 className="text-destructive" />
    </Button>
  )
}

export default function AppealsPage() {
  const [filters, setFilters] = useState<AppealFilters>({ page: 1, status: '', q: '', scope: 'mine' })
  const [dialogOpen, setDialogOpen] = useState(false)
  const canReadAny = useCan('appeals:read:any')
  const appeals = useAppeals(filters)
  const patch = (p: Partial<AppealFilters>) => setFilters((f) => ({ ...f, page: 1, ...p }))

  return (
    <>
      <PageHeader
        title="Обращения МФЦ"
        description="Агентная обработка обращений граждан: классификация, поиск законов, черновик ответа на проверку."
        actions={
          <Can permission="appeals:write">
            <Button onClick={() => setDialogOpen(true)}>
              <Plus /> Загрузить
            </Button>
          </Can>
        }
      />
      {canReadAny && <StatsPanel scope={filters.scope} />}
      <div className="mb-4 flex flex-wrap gap-2">
        <Input
          className="max-w-xs"
          placeholder="Поиск"
          aria-label="Поиск"
          value={filters.q}
          onChange={(e) => patch({ q: e.target.value })}
        />
        <Select
          className="w-48"
          aria-label="Статус"
          value={filters.status}
          onChange={(e) => patch({ status: e.target.value as AppealStatus | '' })}
        >
          <option value="">Все статусы</option>
          {Object.entries(statusLabel).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        {canReadAny && (
          <Select
            className="w-48"
            aria-label="Чьи обращения"
            value={filters.scope}
            onChange={(e) => patch({ scope: e.target.value as 'mine' | 'all' })}
          >
            <option value="mine">Мои</option>
            <option value="all">Все пользователи</option>
          </Select>
        )}
      </div>

      {appeals.isPending ? (
        <LoadingState />
      ) : appeals.isError ? (
        <ErrorState error={appeals.error} onRetry={() => appeals.refetch()} />
      ) : appeals.data.items.length === 0 ? (
        <EmptyState
          title="Обращений нет"
          description={filters.q || filters.status ? 'Измените фильтры.' : 'Загрузите первое обращение.'}
          action={
            <Can permission="appeals:write">
              <Button variant="outline" onClick={() => setDialogOpen(true)}>
                <Plus /> Загрузить обращение
              </Button>
            </Can>
          }
        />
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Обращение</TableHead>
                <TableHead>Категория</TableHead>
                <TableHead>Статус</TableHead>
                <TableHead>Обновлено</TableHead>
                <TableHead className="w-16" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {appeals.data.items.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    <Link
                      to={`/appeals/${a.id}`}
                      className="block max-w-md truncate font-medium hover:underline"
                    >
                      {a.masked_text || a.id}
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{a.category || '—'}</TableCell>
                  <TableCell>
                    <Badge variant={statusVariant[a.status]}>{statusLabel[a.status]}</Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {formatDateTime(a.updated_at)}
                  </TableCell>
                  <TableCell>
                    <RowActions appeal={a} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pagination meta={appeals.data.meta} onPage={(page) => setFilters((f) => ({ ...f, page }))} />
        </>
      )}
      <CreateDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />
    </>
  )
}
