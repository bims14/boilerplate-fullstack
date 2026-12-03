import { expect, it } from 'vitest'
import { conciseSpeech, deliveryDetails, speechWords, voiceDeliveryStats } from './voiceDelivery'
import { describeSmartOrder, speechDefaults } from './speech'
import { initialPhone, phoneReducer } from './model'

it('keeps automatic offers and long acknowledgements within twelve words, retaining requested details', () => {
  const s = phoneReducer(initialPhone(), { type: 'inject', kind: 'great' })
  for (const order of s.orders) {
    const text = describeSmartOrder(order, speechDefaults, false)
    expect(speechWords(text)).toBeLessThanOrEqual(12)
    expect(text).toContain(String(order.price))
  }
  const long =
    'Фильтры обновлены. Цена от 700 рублей, подача до двух километров, комиссия двадцать процентов и расходы десять рублей на километр.'
  expect(conciseSpeech(long)).toBe('Фильтры обновлены.')
  expect(conciseSpeech(long, true)).toBe(long)
  expect(
    speechWords(
      conciseSpeech(
        'Один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать',
      ),
    ),
  ).toBe(12)
})
it('counts only playback starts, deduplicates chunks and distinguishes generated from completed speech', () => {
  let s = initialPhone()
  const add = (details: Record<string, unknown>) => {
    s = phoneReducer(s, { type: 'diagnostic', text: 'test', details })
  }
  add({ event: 'offer_presented', order_id: 'a' })
  add({ event: 'speech_transcript', utterance_id: 'never-played', generated_text: 'Не было слышно' })
  add(
    deliveryDetails('a', 'Выгодный заказ. 300 рублей.', {
      orderId: '1',
      generation: 0,
      revision: 0,
      profitable: true,
      rate: 900,
      profit: 200,
    }),
  )
  add(deliveryDetails('a', 'Выгодный заказ. 300 рублей.'))
  add({ event: 'speech_transcript', utterance_id: 'a', generated_text: 'Выгодный заказ. Триста рублей.' })
  add({ event: 'speech_finished', utterance_id: 'a' })
  add(deliveryDetails('b', 'Заказ принят.'))
  add({ event: 'speech_interrupted', utterance_id: 'b' })
  const stats = voiceDeliveryStats(s.logs)
  expect(stats).toMatchObject({
    utterances: 2,
    averageWords: 3,
    confirmedTexts: 1,
    estimatedTexts: 1,
    interrupted: 1,
  })
  expect(deliveryDetails('c', 'Подробности', undefined, true).event).toBe('announce')
  expect(deliveryDetails('d', 'Заказ принят.').event).toBe('speech_started')
})

it('labels literal synthesis input separately from an independent provider transcript', () => {
  let s = initialPhone()
  for (const details of [
    deliveryDetails('tts', 'Заказ принят.'),
    {
      event: 'speech_transcript',
      utterance_id: 'tts',
      generated_text: 'Заказ принят.',
      text_source: 'tts_input',
    },
    { event: 'speech_finished', utterance_id: 'tts' },
  ])
    s = phoneReducer(s, { type: 'diagnostic', text: 'test', details })
  expect(voiceDeliveryStats(s.logs)).toMatchObject({
    synthesizedTexts: 1,
    confirmedTexts: 0,
    estimatedTexts: 0,
  })
})

it('never includes order identifiers or completion notices in spoken text, including details', () => {
  for (const detailed of [false, true]) {
    expect(conciseSpeech('Заказ #871586 принят.', detailed)).toBe('Заказ принят.')
    expect(conciseSpeech('Ставка 460 ₽ по #427881 отправлена.', detailed)).toBe(
      'Ставка 460 рублей отправлена.',
    )
    expect(conciseSpeech('Заказ #123 завершён · +300 ₽', detailed)).toBe('')
    expect(conciseSpeech('Заработано 900 ₽, завершено 3 поездок.', detailed)).toBe('Заработано 900 рублей.')
  }
})
