import type { PhoneLog } from './model'

export interface SpeechOffer {
  orderId: string
  generation: number
  revision: number
  profitable: boolean
  price?: number
  rate?: number
  profit?: number
}
export interface SpeechPlaybackOptions {
  orderId?: string
  generation?: number
  detailed?: boolean
  offer?: SpeechOffer
  isCurrent?: () => boolean
}
export const speechWordLimit = 12
export function speechWords(text: string) {
  return text.match(/[\p{L}\p{N}]+(?:[.,-][\p{L}\p{N}]+)*/gu)?.length ?? 0
}
// Keep the full explanation in the UI. Automatic audio uses whole sentences
// where possible; explicit requests for details retain the original text.
export function conciseSpeech(text: string, detailed = false) {
  // Order identifiers remain in UI/diagnostics and never enter spoken text.
  text = text
    .replace(/по\s+#[\w-]+/giu, '')
    .replace(/#[\w-]+/gu, '')
    .replace(/(?:\bid|идентификатор)\s*(?:заказа)?\s*[:=]?\s*[\w-]+/giu, '')
    .replace(/[,;]\s*завершено\s+\d+\s+поезд[\p{L}]*/giu, '')
    .replace(/[^.!?]*(?:заверш[её]н|завершени[еяю]|закончен)[^.!?]*(?:[.!?]|$)/giu, '')
    .replace(/\s+([,.:;!?])/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .replace(/₽\/ч/g, 'рублей в час')
    .replace(/₽\/км/g, 'рублей на километр')
    .replace(/₽/g, 'рублей')
    .replace(/%/g, 'процентов')
  if (detailed || speechWords(text) <= speechWordLimit) return text
  const sentences = text.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [text]
  let result = ''
  for (const sentence of sentences) {
    if (speechWords(result + sentence) > speechWordLimit) break
    result += sentence
  }
  if (result.trim()) return result.trim()
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+(?:[.,-][\p{L}\p{N}]+)*/gu)]
  const last = tokens[speechWordLimit - 1]
  return text.slice(0, last.index! + last[0].length).replace(/[,:;—-]+$/, '') + '.'
}
export function deliveryDetails(id: string, text: string, offer?: SpeechOffer, detailed = false) {
  return {
    event: offer?.profitable ? 'recommend' : offer || detailed ? 'announce' : 'speech_started',
    purpose: offer ? 'recommendation' : detailed ? 'requested_details' : 'reply',
    utterance_id: id,
    requested_text: text,
    word_count: speechWords(text),
    text_source: 'application_script',
    order_id: offer?.orderId,
    generation: offer?.generation,
    revision: offer?.revision,
    profitable: offer?.profitable,
    price: offer?.price,
    expected_income_per_hour: offer?.rate,
    net_profit: offer?.profit,
  }
}
export function voiceDeliveryStats(logs: PhoneLog[]) {
  const starts = new Map<string, Record<string, unknown>>()
  const transcripts = new Map<string, string>()
  const synthesisInputs = new Set<string>()
  const interrupted = new Set<string>()
  const finished = new Set<string>()
  let stale = 0
  for (const log of logs) {
    const d = log.details
    if (!d) continue
    if (d.event === 'stale_announcement') stale++
    const id = typeof d.utterance_id === 'string' ? d.utterance_id : undefined
    if (!id) continue
    if (['recommend', 'announce', 'speech_started'].includes(String(d.event)) && !starts.has(id))
      starts.set(id, d)
    if (d.event === 'speech_transcript' && typeof d.generated_text === 'string' && !transcripts.has(id))
      transcripts.set(id, d.generated_text)
    if (d.event === 'speech_transcript' && d.text_source === 'tts_input') synthesisInputs.add(id)
    if (d.event === 'speech_interrupted') interrupted.add(id)
    if (d.event === 'speech_finished') finished.add(id)
  }
  let words = 0,
    confirmed = 0,
    synthesized = 0,
    estimated = 0,
    long = 0
  for (const [id, d] of starts) {
    const transcript = finished.has(id) && !interrupted.has(id) ? transcripts.get(id) : undefined
    const n = transcript === undefined ? Number(d.word_count) : speechWords(transcript)
    if (transcript === undefined) estimated++
    else if (synthesisInputs.has(id)) synthesized++
    else confirmed++
    words += Number.isFinite(n) ? n : 0
    if (n > speechWordLimit) long++
  }
  return {
    utterances: starts.size,
    averageWords: starts.size ? words / starts.size : undefined,
    confirmedTexts: confirmed,
    synthesizedTexts: synthesized,
    estimatedTexts: estimated,
    interrupted: [...interrupted].filter((id) => starts.has(id)).length,
    longUtterances: long,
    staleAnnouncements: stale,
  }
}
