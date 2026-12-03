import type { MarketReplayFrame } from './market'

export interface VoiceScenario {
  name: string
  shiftId: string
  driverId: string
  frames: MarketReplayFrame[]
  notifications: { at: number; orderId: string; pickupKm: number; price: number }[]
  semifinal?: boolean
  orders: MarketReplayFrame['orders']
  duration: number
}
type Row = Record<string, string>
export function parseCSV(text: string): Row[] {
  const records: string[][] = []
  let row: string[] = [],
    field = '',
    quoted = false
  text = text.replace(/^\uFEFF/, '')
  for (let i = 0; i <= text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else if (c === undefined) throw new Error('В CSV не закрыта кавычка.')
      else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === undefined) {
      row.push(field.replace(/\r$/, ''))
      field = ''
      if (row.some(Boolean)) records.push(row)
      row = []
    } else field += c
  }
  const headers = records.shift()?.map((v) => v.trim())
  if (!headers || new Set(headers).size !== headers.length) throw new Error('Некорректный заголовок CSV.')
  return records.map((values, i) => {
    if (values.length !== headers.length) throw new Error(`CSV: неверное число колонок в строке ${i + 2}.`)
    return Object.fromEntries(headers.map((key, j) => [key, values[j].trim()]))
  })
}
function number(value: string, label: string, positive = false) {
  const n = value === '' || value === undefined ? NaN : Number(value)
  if (!Number.isFinite(n) || n < 0 || (positive && n === 0))
    throw new Error(`Некорректное значение ${label}.`)
  return n
}
function timestamp(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(value ?? ''))
    throw new Error(`Некорректная дата: ${value}.`)
  const n = Date.parse(value.replace(' ', 'T') + 'Z') / 1000
  if (!Number.isFinite(n)) throw new Error(`Некорректная дата: ${value}.`)
  return n
}
function requireColumns(rows: Row[], columns: string[], name: string) {
  if (!rows.length || columns.some((c) => !(c in rows[0])))
    throw new Error(`В ${name} отсутствуют строки или обязательные колонки: ${columns.join(', ')}.`)
}
export function importVoiceScenarios(
  files: Record<string, string>,
  rehearseSemifinal = false,
): VoiceScenario[] {
  for (const name of ['orders.csv', 'feed_snapshots.csv', 'smart_notifications.csv'])
    if (!(name in files)) throw new Error(`Выберите все три файла. Не найден ${name}.`)
  const orders = parseCSV(files['orders.csv']),
    feed = parseCSV(files['feed_snapshots.csv']),
    notifications = parseCSV(files['smart_notifications.csv'])
  const semifinal =
    rehearseSemifinal || 'zone_distances.csv' in files || (orders.length > 0 && !('cancel_ts' in orders[0]))
  if (orders.length > 100_000 || feed.length > 10_000 || notifications.length > 10_000)
    throw new Error(
      'Для одного сценария используйте до 100 000 заказов, 10 000 снимков и 10 000 уведомлений.',
    )
  requireColumns(
    orders,
    [
      'order_id',
      'created_ts',
      'from_zone',
      'to_zone',
      'trip_distance_m',
      'trip_duration_s',
      'passenger_price',
    ],
    'orders.csv',
  )
  requireColumns(
    feed,
    ['shift_id', 'driver_id', 'ts', 'driver_zone', 'order_ids', 'pickup_m'],
    'feed_snapshots.csv',
  )
  // An empty notification file with its header is a valid scenario without popups.
  if (notifications.length)
    requireColumns(
      notifications,
      ['shift_id', 'driver_id', 'order_id', 'sent_ts', 'price', 'pickup_m'],
      'smart_notifications.csv',
    )
  const byID = new Map<string, Row>()
  for (const o of orders) {
    if (!o.order_id || byID.has(o.order_id))
      throw new Error(`Повторяющийся или пустой order_id: ${o.order_id}.`)
    number(o.trip_distance_m, 'trip_distance_m')
    number(o.trip_duration_s, 'trip_duration_s', true)
    number(o.passenger_price, 'passenger_price', true)
    timestamp(o.created_ts)
    if (o.cancel_ts) timestamp(o.cancel_ts)
    byID.set(o.order_id, o)
  }
  const groups = new Map<string, Row[]>()
  for (const row of feed) {
    if (!row.shift_id || !row.driver_id) throw new Error('Не указан shift_id или driver_id.')
    const key = `${row.shift_id}:${row.driver_id}`
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  return [...groups.values()].map((rows) => {
    rows.sort((a, b) => timestamp(a.ts) - timestamp(b.ts))
    const start = timestamp(rows[0].ts),
      shiftId = rows[0].shift_id,
      driverId = rows[0].driver_id
    const build = (id: string, pickupM: string) => {
      const o = byID.get(id)
      if (!o) throw new Error(`Заказ ${id} отсутствует в orders.csv.`)
      const pickupKm = number(pickupM, 'pickup_m') / 1000
      return {
        id,
        fromZone: o.from_zone,
        toZone: o.to_zone,
        price: number(o.passenger_price, 'passenger_price', true),
        pickupKm,
        pickupMin: (pickupKm / 25) * 60,
        tripKm: Number(o.trip_distance_m) / 1000,
        tripMin: Number(o.trip_duration_s) / 60,
        market: null,
        economics: { nextWait: 300 },
        expiresAt: !semifinal && o.cancel_ts ? timestamp(o.cancel_ts) - start : undefined,
      }
    }
    const frames = rows
      .filter((row) => !semifinal || timestamp(row.ts) < start + 600)
      .map((row) => {
        const ids = row.order_ids ? row.order_ids.split(';') : [],
          pickups = row.pickup_m ? row.pickup_m.split(';') : []
        if (ids.length !== pickups.length || new Set(ids).size !== ids.length)
          throw new Error(`Снимок ${row.ts}: order_ids и pickup_m не совпадают.`)
        const at = timestamp(row.ts) - start
        return {
          at,
          timestamp: row.ts,
          driverZone: row.driver_zone,
          orders: ids
            .map((id, i) => build(id, pickups[i]))
            .filter(
              (o) =>
                timestamp(byID.get(o.id)!.created_ts) <= start + at &&
                (o.expiresAt === undefined || o.expiresAt > at),
            ),
        }
      })
    const events = notifications
      .filter((r) => r.shift_id === shiftId && r.driver_id === driverId)
      .map((r) => ({
        at: timestamp(r.sent_ts) - start,
        orderId: r.order_id,
        pickupKm: number(r.pickup_m, 'pickup_m') / 1000,
        price: number(r.price, 'price', true),
      }))
      .filter((r) => r.at >= 0 && (!semifinal || r.at < 600))
      .sort((a, b) => a.at - b.at)
    const all = new Map(frames.flatMap((f) => f.orders).map((o) => [o.id, o]))
    for (const n of events)
      if (!all.has(n.orderId)) all.set(n.orderId, build(n.orderId, String(n.pickupKm * 1000)))
    return {
      name: `Смена ${shiftId} · водитель ${driverId}`,
      shiftId,
      driverId,
      frames,
      notifications: events,
      orders: [...all.values()],
      semifinal,
      duration: semifinal ? 600 : events.reduce((end, e) => Math.max(end, e.at + 8), frames.at(-1)!.at + 30),
    }
  })
}
