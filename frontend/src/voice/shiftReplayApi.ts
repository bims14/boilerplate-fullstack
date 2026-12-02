const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '') + '/api/v1/drivee/replay/shifts'

export interface ReplayOrder {
  order_id: number
  from_zone: string
  to_zone: string
  passenger_price: number
  pickup_m: number
  trip_distance_m: number
  trip_duration_s: number
  suggested_bid: number
  rub_per_hour: number
  matches_filters: boolean
}

export interface ReplaySettings {
  smart_feed_enabled: boolean
  voice_enabled: boolean
  min_price: number
  max_pickup_m: number
}

export interface ReplayView {
  shift_id: string
  ts: string
  started: boolean
  finished: boolean
  settings: ReplaySettings
  feed: ReplayOrder[]
  notifications: ReplayOrder[]
  decisions: Record<string, { action: string; bid?: number }>
}

export interface ReplayUtterance {
  id: string
  text: string
  action: string
  order_id?: number
}

export class ReplayApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

async function checked(response: Response) {
  if (response.ok) return response
  const body = await response.json().catch(() => null)
  const message =
    response.status === 413 ? 'Файлы превышают лимит загрузки. Выберите CSV одной смены.'
    : response.status === 404 && !body ? 'Обновите API до версии с проигрывателем смен.'
    : body?.error?.message || `Ошибка API (${response.status})`
  throw new ReplayApiError(response.status, message)
}

export function createReplayApi(signal: AbortSignal) {
  async function request(path: string, method: string, data?: object) {
    const multipart = data instanceof FormData
    const response = await fetch(base + path, {
      method,
      credentials: 'include',
      signal,
      headers: data && !multipart ? { 'Content-Type': 'application/json' } : undefined,
      body: multipart ? data : data ? JSON.stringify(data) : undefined,
    })
    return checked(response)
  }

  return {
    json: async <T>(path: string, method = 'GET', data?: object): Promise<T> =>
      (await request(path, method, data)).json(),
    csv: async (path: string) => (await request(path, 'GET')).blob(),
  }
}
