import type { PhoneCommandIntent, PhoneOrder, PhoneSettings, PhoneState } from './model'
export interface SpeechSettings {
  enabled: boolean
  pointA: boolean
  pointB: boolean
  price: boolean
  voiceControl: boolean
  pickup: boolean
  duration: boolean
  payment: boolean
  comment: boolean
  results: boolean
  mode: 'brief' | 'full'
  quietTrip: boolean
  frequency: 'normal' | 'rare'
  provider: 'routerai' | 'browser'
  listeningMode: 'button' | 'smart'
  rate: number
  bargeIn: boolean
  duckSpeech: boolean
  shortAnnouncement: boolean
  echoCancellation: boolean
}
export const speechDefaults: SpeechSettings = {
  enabled: false,
  pointA: true,
  pointB: true,
  price: true,
  voiceControl: true,
  pickup: true,
  duration: false,
  payment: false,
  comment: false,
  results: true,
  mode: 'brief',
  quietTrip: true,
  frequency: 'normal',
  provider: 'routerai',
  listeningMode: 'button',
  rate: 1,
  bargeIn: true,
  duckSpeech: true,
  shortAnnouncement: true,
  echoCancellation: true,
}
export function speechRate(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(2, Math.max(0.75, value)) : 1
}
export function loadSpeechSettings(): SpeechSettings {
  try {
    const raw = JSON.parse(localStorage.getItem('drivee.speech.v1') || '{}'),
      s = { ...speechDefaults }
    for (const k of Object.keys(s) as (keyof SpeechSettings)[]) {
      if (
        typeof raw[k] === typeof s[k] &&
        (typeof raw[k] === 'boolean' ||
          (
            {
              mode: ['brief', 'full'],
              frequency: ['normal', 'rare'],
              provider: ['routerai', 'browser'],
              listeningMode: ['button', 'smart'],
            } as Record<string, string[]>
          )[k]?.includes(raw[k]))
      )
        (s as unknown as Record<string, unknown>)[k] = raw[k]
    }
    s.rate = speechRate(raw.rate)
    return s
  } catch {
    return { ...speechDefaults }
  }
}
export function describeOrder(o: PhoneOrder, s: SpeechSettings): string {
  const pieces: string[] = []
  const address = (text: string) => (s.mode === 'brief' ? text.split(',')[0] : text)
  if (s.pointA && o.from) pieces.push(`Подача: ${address(o.from)}.`)
  if (s.pointB && o.to) pieces.push(`Ехать до: ${address(o.to)}.`)
  if (s.price) pieces.push(`Цена ${o.price} рублей.`)
  if (s.pickup) pieces.push(`До отправителя ${o.pickupKm} километра, ${o.pickupMin} минуты.`)
  if (s.duration) pieces.push(`Поездка ${o.tripMin} минут.`)
  if (s.payment) pieces.push('Оплата переводом.')
  if (s.comment && o.comment) pieces.push(o.comment)
  return pieces.join(' ')
}
export function describeSmartOrder(o: PhoneOrder, s: SpeechSettings, nearby: boolean): string {
  if (!s.shortAnnouncement) return describeOrder(o, { ...s, comment: s.bargeIn ? false : s.comment })
  const pieces: string[] = []
  if (s.price) pieces.push(`${o.price} рублей.`)
  if (s.pickup) pieces.push(`Подача ${o.pickupKm} километра, ${o.pickupMin} минуты.`)
  if (s.duration) pieces.push(`Поездка ${o.tripMin} минут.`)
  return pieces.length ? `${nearby ? 'Заказ рядом.' : 'Выгодный заказ.'} ${pieces.join(' ')}` : ''
}
export function canAnnounce(s: SpeechSettings, state: PhoneState) {
  return s.enabled && !(s.quietTrip && state.phase === 'trip')
}
const numbers: Record<string, number> = {
  ноль: 0,
  один: 1,
  одну: 1,
  два: 2,
  две: 2,
  двух: 2,
  три: 3,
  трех: 3,
  четыре: 4,
  четырех: 4,
  пять: 5,
  пяти: 5,
  шесть: 6,
  семь: 7,
  восемь: 8,
  девять: 9,
  десять: 10,
  одиннадцать: 11,
  двенадцать: 12,
  тринадцать: 13,
  четырнадцать: 14,
  пятнадцать: 15,
  шестнадцать: 16,
  семнадцать: 17,
  восемнадцать: 18,
  девятнадцать: 19,
  двадцать: 20,
  тридцать: 30,
  сорок: 40,
  пятьдесят: 50,
  шестьдесят: 60,
  семьдесят: 70,
  восемьдесят: 80,
  девяносто: 90,
  сто: 100,
  ста: 100,
  двести: 200,
  двухсот: 200,
  триста: 300,
  трехсот: 300,
  четыреста: 400,
  четырехсот: 400,
  пятьсот: 500,
  пятисот: 500,
  шестьсот: 600,
  шестисот: 600,
  семьсот: 700,
  семисот: 700,
  восемьсот: 800,
  восьмисот: 800,
  девятьсот: 900,
  девятисот: 900,
}
// Fast path mirrors the deterministic Go parser and is covered by Russian command regression cases.
export function parseFastCommand(text: string): PhoneCommandIntent {
  const words: string[] = []
  let value = -1
  for (const token of text.toLowerCase().replaceAll('ё', 'е').split(/\s+/)) {
    const word = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    if (word in numbers) {
      value = Math.max(0, value) + numbers[word]
      continue
    }
    if (value >= 0) {
      words.push(String(value))
      value = -1
    }
    if (word) words.push(word)
  }
  if (value >= 0) words.push(String(value))
  const t = words.join(' '),
    result = { kind: '', price: 0, pickup_m: 0 }
  const exact: Record<string, string> = {
    бери: 'accept',
    'бери заказ': 'accept',
    'принимай заказ': 'accept',
    'прими заказ': 'accept',
    принимаю: 'accept',
    'принимаю заказ': 'accept',
    беру: 'accept',
    прими: 'accept',
    принимай: 'accept',
    принять: 'accept',
    пропусти: 'skip',
    пропустить: 'skip',
    пропускай: 'skip',
    'озвучь заказ': 'announce',
    'расскажи о заказе': 'announce',
    'сколько поставить': 'suggest',
    'подскажи ставку': 'suggest',
    'какую цену предложить': 'suggest',
    'сбрось фильтры': 'reset',
    'сбрось условия': 'reset',
    'сбросить условия': 'reset',
  }
  if (exact[t]) return { ...result, kind: exact[t] }
  if (t.includes('сколько') && t.includes('заработ')) return { ...result, kind: 'earnings' }
  const bid = t.match(/^(ставь|поставь|ставка|предложи) ([0-9]+)( руб(ль|ля|лей)?)?$/)
  if (bid) return { ...result, kind: 'bid', price: Number(bid[2]) }
  const settings: Partial<PhoneSettings> = {}
  const amount = '([0-9]+(?:[.,][0-9]+)?)'
  const greatRate = t.match(
    new RegExp(`(?:модальн[а-я]* (?:окно )?|очень выгодн[а-я]* (?:заказ[а-я]* )?)(?:от |порог )?${amount}`),
  )
  const goodRate = !greatRate && t.match(new RegExp(`выгодн[а-я]* (?:заказ[а-я]* )?(?:от |порог )?${amount}`))
  const cost = t.match(new RegExp(`расход[а-я]* (?:на км |на километр )?${amount}`))
  const commission = t.match(new RegExp(`комисси[а-я]* ${amount}`))
  if (greatRate) settings.greatRate = Number(greatRate[1].replace(',', '.'))
  if (goodRate) settings.goodRate = Number(goodRate[1].replace(',', '.'))
  if (cost) settings.costPerKm = Number(cost[1].replace(',', '.'))
  if (commission) settings.commission = Number(commission[1].replace(',', '.')) / 100
  if (Object.keys(settings).length) return { ...result, kind: 'settings', settings }
  if (/без (?:ограничения (?:цены|по цене)|минимальной цены)|убери (?:фильтр цены|минимальную цену)/.test(t))
    settings.minPrice = 0
  if (
    /без (?:ограничения (?:подачи|по подаче)|ограничений по подаче)|убери (?:радиус|ограничение подачи)/.test(
      t,
    )
  )
    settings.maxPickup = 0
  const min = t.match(/(от|минимум|минимальная цена) ([0-9]+)/)
  if (min && Number(min[2]) === 0) settings.minPrice = 0
  if (min) {
    result.kind = 'filter'
    result.price = Number(min[2])
  }
  const pickup = t.match(
    /(до|не дальше|максимум) ([0-9]+([.,][0-9]+)?) (км|километр[а-я]*|метр[а-я]*|м)($| )/,
  )
  if (pickup && Number(pickup[2].replace(',', '.')) === 0) settings.maxPickup = 0
  if (pickup) {
    result.kind = 'filter'
    result.pickup_m = Math.trunc(Number(pickup[2].replace(',', '.')) * (pickup[4].startsWith('к') ? 1000 : 1))
  }
  return Object.keys(settings).length
    ? {
        ...result,
        kind: 'filter',
        settings: {
          ...(min ? { minPrice: result.price } : {}),
          ...(pickup ? { maxPickup: result.pickup_m / 1000 } : {}),
          ...settings,
        },
      }
    : result
}
