import { expect, it } from 'vitest'
import { appendCommandFragment, completeSpokenCommand } from './commandFragments'
it('collects a fragmented amount and target, allowing a fresh correction or a truncated valid command', () => {
  let text = appendCommandFragment('', 'Повысь')
  expect(completeSpokenCommand(text)).toBeNull()
  text = appendCommandFragment(text, 'на')
  expect(completeSpokenCommand(text)).toBeNull()
  text = appendCommandFragment(text, '50 рублей первый')
  expect(completeSpokenCommand(text)).toMatchObject({ kind: 'bid', orderIndex: 1 })
  text = appendCommandFragment(text, 'заказ')
  expect(completeSpokenCommand(text)).toMatchObject({ kind: 'bid', orderIndex: 1, bidChange: { value: 50 } })
  expect(appendCommandFragment('Повысь заказ', 'повысь на')).toBe('повысь на')
  expect(appendCommandFragment('Повысь заказ', 'на 50 руб первый заказ')).toBe('Повысь заказ на 50 руб первый заказ')
})
it('does not duplicate a repeated prefix or manufacture a missing amount', () => {
  expect(appendCommandFragment('Повысь на', 'Повысь на 50 руб первый заказ')).toBe(
    'Повысь на 50 руб первый заказ',
  )
  expect(completeSpokenCommand('Повысь на')).toBeNull()
  expect(completeSpokenCommand('заказ')).toBeNull()
})
