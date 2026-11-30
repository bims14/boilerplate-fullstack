import { expect, it } from 'vitest'
import { parseFastCommand } from './speech'
import { appendCommandFragment, completeSpokenCommand } from './commandFragments'

it.each([
  ['Дима, повыси на 50 рублей на первый заказ.', 1],
  ['Дима, повысь на пятьдесят рублей на первый заказ', 1],
  ['добавь 50 рублей к второму заказу', 2],
  ['повысь 50 рублей к первому заказу', 1],
  ['Добавь пятьдесят рублей к 2-му заказу', 2],
] as const)('parses the exact logged increase and preserves its target: %s', (text, orderIndex) => {
  expect(parseFastCommand(text)).toMatchObject({
    kind: 'bid',
    orderIndex,
    bidChange: { value: 50, unit: 'rubles' },
  })
})
it.each([
  'Дима, повысит на 50 рублей первый заказ',
  'Дима, не повыси на 50 рублей на первый заказ',
  'повыси на 50 рублей на первый заказ на второй заказ',
  'добавь 50 рублей к первому заказу или второму заказу',
  'Дима, повыси на',
])('does not turn ambiguous speech into an increase: %s', (text) => {
  expect(parseFastCommand(text).kind).toBe('')
  expect(completeSpokenCommand(text)).toBeNull()
})
it('treats the explicit ASR alias as the start of a correction', () => {
  const text = appendCommandFragment('Повысь заказ', 'повыси на 50 рублей к второму заказу')
  expect(text).toBe('повыси на 50 рублей к второму заказу')
  expect(completeSpokenCommand(text)).toMatchObject({ kind: 'bid', orderIndex: 2 })
})
