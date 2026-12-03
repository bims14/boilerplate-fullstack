import { estimate } from './model'
import type { PhoneCommandIntent, PhoneOrder, PhoneSettings, PhoneState } from './model'
export const speechModels = [
  { id: '', label: 'Модель сервера (по умолчанию)' },
  { id: 'google/gemini-3.1-flash-tts-preview', label: 'Google · Gemini 3.1 Flash TTS Preview' },
  { id: 'microsoft/mai-voice-2.1-flash', label: 'Microsoft · MAI-Voice-2.1-Flash' },
  { id: 'x-ai/grok-voice-tts-1.0', label: 'xAI · Grok Voice TTS 1.0' },
] as const
export type SpeechModel = (typeof speechModels)[number]['id']
export interface SpeechSettings {
  engine: 'routerai' | 'yandex'
  engineVersion: number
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
  sttModel: 'openai/whisper-large-v3-turbo' | 'openai/gpt-4o-mini-transcribe'
  sttModelVersion: number
  model: SpeechModel
  listeningMode: 'button' | 'smart'
  rate: number
  bargeIn: boolean
  duckSpeech: boolean
  shortAnnouncement: boolean
  echoCancellation: boolean
  wakeWordEnabled: boolean
}
export const speechDefaults: SpeechSettings = {
  engine: 'yandex',
  engineVersion: 1,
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
  model: '',
  sttModel: 'openai/whisper-large-v3-turbo',
  sttModelVersion: 2,
  listeningMode: 'button',
  rate: 1,
  bargeIn: true,
  duckSpeech: true,
  shortAnnouncement: true,
  echoCancellation: true,
  wakeWordEnabled: false,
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
              engine: ['routerai', 'yandex'],
              model: speechModels.map((model) => model.id),
              sttModel: ['openai/whisper-large-v3-turbo', 'openai/gpt-4o-mini-transcribe'],
              listeningMode: ['button', 'smart'],
            } as Record<string, string[]>
          )[k]?.includes(raw[k]))
      )
        (s as unknown as Record<string, unknown>)[k] = raw[k]
    }
    // One-time switch for installations that saved the former Mini default.
    // Subsequent explicit selections of Whisper remain persistent.
    if (raw.sttModelVersion !== speechDefaults.sttModelVersion) s.sttModel = speechDefaults.sttModel
    // Apply the new default once; later explicit choices remain persistent.
    if (raw.engineVersion !== speechDefaults.engineVersion) s.engine = speechDefaults.engine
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
  if (s.pickup) pieces.push(`Подача ${Math.round(o.pickupKm * 10) / 10} километра.`)
  if (s.duration && (!s.price || !s.pickup)) pieces.push(`Поездка ${Math.round(o.tripMin * 10) / 10} минут.`)
  return pieces.length ? `${nearby ? 'Заказ рядом.' : 'Выгодный заказ.'} ${pieces.join(' ')}` : ''
}
export function describeRecommendation(
  o: PhoneOrder,
  s: SpeechSettings,
  nearby: boolean,
  semifinal: boolean,
) {
  if (!semifinal) return describeSmartOrder(o, { ...s, shortAnnouncement: true }, nearby)
  const pickupM = Math.round((o.pickupKm * 1000) / 100) * 100
  return `Рекомендую. ${o.price} рублей, подача ${pickupM} метров.`
}
export function canAnnounce(s: SpeechSettings, state: PhoneState) {
  return s.enabled && !(s.quietTrip && state.phase === 'trip')
}
// Nearby notifications can be shown silently. Only current profitable offers
// may start unsolicited speech; requested details use a separate playback path.
export function canAnnounceOffer(settings: SpeechSettings, state: PhoneState, order?: PhoneOrder) {
  if (!order || !canAnnounce(settings, state) || order.status !== 'feed' || order.expires <= state.time)
    return false
  const score = estimate(order, state.settings)
  return score.tier !== 'ordinary' && (settings.frequency !== 'rare' || score.tier === 'great')
}
const numbers: Record<string, number> = {
  ноль: 0,
  один: 1,
  одну: 1,
  одного: 1,
  одной: 1,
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
  шести: 6,
  семь: 7,
  семи: 7,
  восемь: 8,
  восьми: 8,
  девять: 9,
  девяти: 9,
  десять: 10,
  десяти: 10,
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
// STT spells numbers/currency out while TTS templates contain digits/symbols.
// Compare the remaining words so the assistant's own reply is not a new command.
export function normalizeSpeechEcho(text: string) {
  return text
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(
      (word) =>
        !(word in numbers) &&
        !/^\d+$/.test(word) &&
        !['руб', 'рубль', 'рубля', 'рублей', 'тысяча', 'тысячи', 'тысяч', 'тысячу'].includes(word),
    )
    .join(' ')
}
// Fast path mirrors the deterministic Go parser and is covered by Russian command regression cases.
export function parseFastCommand(text: string): PhoneCommandIntent {
  const ordinals: Record<string, number> = {
    первый: 1,
    первого: 1,
    первому: 1,
    первую: 1,
    второй: 2,
    второго: 2,
    второму: 2,
    вторую: 2,
    третий: 3,
    третьего: 3,
    третьему: 3,
    третью: 3,
    четвертый: 4,
    четвертого: 4,
    четвертому: 4,
    пятый: 5,
    пятого: 5,
    пятому: 5,
    шестой: 6,
    шестого: 6,
    шестому: 6,
    седьмой: 7,
    седьмого: 7,
    седьмому: 7,
    восьмой: 8,
    восьмого: 8,
    восьмому: 8,
    девятый: 9,
    девятого: 9,
    девятому: 9,
    десятый: 10,
    десятого: 10,
    десятому: 10,
  }
  const normalized = text
    .toLowerCase()
    .replaceAll('ё', 'е')
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^дима(?:[\s,.:!?]+|$)/, '')
    .replace(/^повыси(?=\s|$)/, 'повысь')
    .replace(/(\d)(км|километр[а-я]*|метр[а-я]*|м|руб[а-я]*|₽)(?=\s|$)/g, '$1 $2')
  text = normalized
  const ordinalPattern = Object.keys(ordinals).join('|')
  const findTarget = (value: string) =>
    value.match(
      new RegExp(`(?:^|\\s)(?:на |для |к )?(${ordinalPattern}|[0-9]+(?:-й|-го|-му)?) заказ(?:а|у)?(?=\\s|$)`),
    ) ?? value.match(new RegExp(`(?:^|\\s)(?:на |для |к )?(${ordinalPattern})(?=\\s|$)`))
  const target = findTarget(normalized)
  if (target) {
    const rest = `${normalized.slice(0, target.index)} ${normalized.slice(target.index! + target[0].length)}`
      .trim()
      .replace(/\s+/g, ' ')
    if (findTarget(rest)) return { kind: '', price: 0, pickup_m: 0 }
    const orderIndex = ordinals[target[1]] ?? Number.parseInt(target[1], 10)
    if (/^(выбери|выбрать|открой|открыть|покажи)$/.test(rest))
      return { kind: 'select', price: 0, pickup_m: 0, orderIndex }
    const intent = parseFastCommand(rest)
    return { ...intent, orderIndex }
  }
  if (
    /^(ставь|поставь|ставка|предложи|повысь|повышай|подними|увеличь|добавь|накинь|на).*\s-\d/i.test(
      text.trim(),
    )
  )
    return { kind: 'bid', price: -1, pickup_m: 0 }
  const words: string[] = []
  let value = -1
  for (const token of text.toLowerCase().replaceAll('ё', 'е').replaceAll('%', ' процентов ').split(/\s+/)) {
    const word = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    if (['тысяча', 'тысячи', 'тысяч', 'тысячу'].includes(word)) {
      value = Math.max(1, value) * 1000
      continue
    }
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
    брать: 'accept',
    взять: 'accept',
    'взять заказ': 'accept',
    возьми: 'accept',
    'возьми заказ': 'accept',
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
    'сколько стоит заказ': 'suggest',
    'сбрось фильтры': 'reset',
    'сбрось фильтр': 'reset',
    'сбросить фильтры': 'reset',
    'очисти фильтр': 'reset',
    'очисти фильтры': 'reset',
    'очистить фильтры': 'reset',
    'сбрось условия': 'reset',
    'сбросить условия': 'reset',
    'сбрось правила': 'reset',
    'сбросить правила': 'reset',
  }
  if (exact[t]) return { ...result, kind: exact[t] }
  if (t.includes('сколько') && /заработ|зарабат/.test(t)) return { ...result, kind: 'earnings' }
  const shorthand = t.match(/^на ([0-9]+(?:[.,][0-9]+)?)(?: (процент[а-я]*|руб[а-я]*))?$/)
  if (shorthand)
    return {
      ...result,
      kind: 'bid',
      bidChange: {
        unit: shorthand[2]?.startsWith('процент') ? 'percent' : 'rubles',
        value: Number(shorthand[1].replace(',', '.')),
      },
    }
  const adjust = t.match(
    /^(?:повысь|повышай|подними|увеличь|добавь|накинуть|накинь)(?: цену| ставку| заказ)?(?: на)? ([0-9]+(?:[.,][0-9]+)?)(?: (процент[а-я]*|руб[а-я]*))?$/,
  )
  if (adjust)
    return {
      ...result,
      kind: 'bid',
      bidChange: {
        unit: adjust[2]?.startsWith('процент') ? 'percent' : 'rubles',
        value: Number(adjust[1].replace(',', '.')),
      },
    }
  const raiseTo = t.match(
    /^(?:повысь|повышай|подними|увеличь)(?: цену| ставку| заказ)? до ([0-9]+)(?: руб[а-я]*)?$/,
  )
  if (raiseTo) return { ...result, kind: 'bid', price: Number(raiseTo[1]) }
  const bid = t.match(/^(ставь|поставь|ставка|предложи) ([0-9]+)( руб(ль|ля|лей)?| рублей)?$/)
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
  const min = t.match(/(от|минимум|мин цена|минимальная цена) ([0-9]+)/)
  if (min && Number(min[2]) === 0) settings.minPrice = 0
  if (min) {
    result.kind = 'filter'
    result.price = Number(min[2])
  }
  const pickup =
    t.match(
      /(до|не дальше|максимум|не более|не больше) ([0-9]+([.,][0-9]+)?) (км|километр[а-я]*|метр[а-я]*|м)($| )/,
    ) ??
    t.match(
      /(?:^| )(подача|максимальная подача|радиус подачи)(?: до| не более| не больше| максимум)? ([0-9]+([.,][0-9]+)?)(?: (км|километр[а-я]*|метр[а-я]*|м))?(?=$| и )/,
    )
  if (pickup && Number(pickup[2].replace(',', '.')) === 0) settings.maxPickup = 0
  if (pickup) {
    result.kind = 'filter'
    result.pickup_m = Math.trunc(
      Number(pickup[2].replace(',', '.')) * (!pickup[4] || pickup[4].startsWith('к') ? 1000 : 1),
    )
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
