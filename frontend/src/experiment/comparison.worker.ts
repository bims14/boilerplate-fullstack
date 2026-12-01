import { evaluateShift, type TrialRequest } from './comparison'

globalThis.addEventListener('message', (event: MessageEvent<TrialRequest>) => {
  try {
    globalThis.postMessage({ result: evaluateShift(event.data) })
  } catch (error) {
    globalThis.postMessage({ error: error instanceof Error ? error.message : 'Ошибка расчёта смены' })
  }
})
