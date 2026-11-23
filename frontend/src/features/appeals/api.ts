// Data layer for the MFC appeals feature: query keys, one hook per operation,
// cache invalidation on writes. Mirrors features/items/api.ts.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/shared/api/client'
import type {
  Appeal,
  AppealCreate,
  AppealStats,
  AppealStatus,
  AppealUpdate,
  FileMeta,
  Job,
  LlmTrace,
  Page,
} from '@/shared/api/types'

export type AppealFilters = { page: number; status: AppealStatus | ''; q: string; scope: 'mine' | 'all' }

export const appealKeys = {
  all: ['appeals'] as const,
  list: (f: AppealFilters) => ['appeals', 'list', f] as const,
  detail: (id: string) => ['appeals', 'detail', id] as const,
  stats: (scope: 'mine' | 'all') => ['appeals', 'stats', scope] as const,
}

export function useAppeals(filters: AppealFilters) {
  return useQuery({
    queryKey: appealKeys.list(filters),
    queryFn: ({ signal }) => api<Page<Appeal>>('/appeals', { query: { ...filters, per_page: 10 }, signal }),
    placeholderData: keepPreviousData,
    meta: { silent: true },
  })
}

export function useAppeal(id: string | undefined) {
  return useQuery({
    queryKey: appealKeys.detail(id ?? ''),
    queryFn: ({ signal }) => api<Appeal>(`/appeals/${id}`, { signal }),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data?.status === 'processing' ? 3_000 : false),
    meta: { silent: true },
  })
}

export function useAppealStats(scope: 'mine' | 'all') {
  return useQuery({
    queryKey: appealKeys.stats(scope),
    queryFn: ({ signal }) => api<AppealStats>('/appeals/stats', { query: { scope }, signal }),
    meta: { silent: true },
  })
}

export function useCreateAppeal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: AppealCreate) => api<Appeal>('/appeals', { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: appealKeys.all }),
  })
}

export function useUploadAppealFile() {
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return api<FileMeta>('/files', { method: 'POST', body: form })
    },
  })
}

export function useUpdateAppeal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: AppealUpdate & { id: string }) =>
      api<Appeal>(`/appeals/${id}`, { method: 'PATCH', body }),
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: appealKeys.all })
      qc.setQueryData(appealKeys.detail(a.id), a)
    },
  })
}

export function useDeleteAppeal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api(`/appeals/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: appealKeys.all }),
  })
}

export function useProcessAppeal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<Job>(`/appeals/${id}/process`, { method: 'POST' }),
    onSuccess: (_job, id) => qc.invalidateQueries({ queryKey: appealKeys.detail(id) }),
  })
}

export function useDecideAppeal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) =>
      api<Appeal>(`/appeals/${id}/${approve ? 'approve' : 'reject'}`, { method: 'POST' }),
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: appealKeys.all })
      qc.setQueryData(appealKeys.detail(a.id), a)
    },
  })
}

export function useExportAppeal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<FileMeta>(`/appeals/${id}/export`, { method: 'POST' }),
    onSuccess: (_f, id) => qc.invalidateQueries({ queryKey: appealKeys.detail(id) }),
  })
}

export function useAppealTraces(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['appeals', 'traces', id],
    queryFn: ({ signal }) => api<LlmTrace[]>(`/appeals/${id}/traces`, { signal }),
    enabled: !!id && enabled,
    meta: { silent: true },
  })
}
