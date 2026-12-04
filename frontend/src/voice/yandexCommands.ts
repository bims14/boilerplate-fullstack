import {
  estimate,
  phoneReducer,
  rankedOrders,
  recordedOrders,
  type PhoneAction,
  type PhoneState,
} from './model'
import { parseFastCommand } from './speech'
import type { VoiceDecision } from './DuplexVoice'

export type YandexScreenMode =
  'feed' | 'order_card' | 'smart_notification' | 'recommendation' | 'bidding' | 'pickup' | 'trip' | 'inactive'
export function yandexVoiceContext(state: PhoneState) {
  const pending = state.orders.find((o) => o.status === 'bid')
  const selected = rankedOrders(state).find((o) => o.id === state.modalId)
  const screen_mode: YandexScreenMode = state.activeId
    ? state.phase === 'trip'
      ? 'trip'
      : 'pickup'
    : pending
      ? 'bidding'
      : selected && state.modalUntil !== undefined && state.time < state.modalUntil
        ? state.modalReason === 'profitable'
          ? 'recommendation'
          : 'smart_notification'
        : selected && state.modalUntil === undefined
          ? 'order_card'
          : state.tab === 'feed' || state.tab === 'priority'
            ? 'feed'
            : 'inactive'
  const defaultOrder = ['smart_notification', 'recommendation', 'order_card'].includes(screen_mode)
    ? selected
    : undefined
  const order_actions_enabled = ['feed', 'order_card', 'smart_notification', 'recommendation'].includes(
    screen_mode,
  )
  return {
    screen_mode,
    generation: state.generation,
    active_order_id: defaultOrder?.id ?? null,
    active_order_revision: defaultOrder ? (defaultOrder.bidAttempt ?? 0) : null,
    order_reference_required: screen_mode === 'feed',
    wake_word_required:
      !state.scenario?.semifinal && !['smart_notification', 'recommendation'].includes(screen_mode),
    order_actions_enabled,
    allowed_commands: order_actions_enabled
      ? [
          'ACCEPT',
          'SKIP',
          'INCREASE',
          'STOP',
          'REPEAT',
          'SELECT',
          'ANNOUNCE',
          'SUGGEST',
          'FILTER',
          'SETTINGS',
          'RESET_FILTERS',
          'EARNINGS',
        ]
      : state.scenario?.semifinal
        ? ['STOP', 'FILTER', 'RESET_FILTERS', 'EARNINGS']
        : ['STOP'],
    orders: (recordedOrders(state) ?? rankedOrders(state)).map((o, i) => ({
      number: i + 1,
      id: o.id,
      revision: o.bidAttempt ?? 0,
      price: o.price,
      from: o.from.slice(0, 80),
      to: o.to.slice(0, 80),
    })),
  }
}

export interface YandexBinding {
  generation: number
  orderId?: string
  activeOffer: boolean
  mode: YandexScreenMode
  orders: { id: string; revision: number; price: number }[]
  spokenOffer?: { id: string; revision: number; price: number }
}
export interface YandexCommandResult {
  ok: boolean
  message: string
  silent?: boolean
  repeat?: boolean
  clarification?: boolean
}

export function captureYandexBinding(state: PhoneState): YandexBinding {
  const context = yandexVoiceContext(state)
  const recorded = recordedOrders(state)
  const incoming =
    context.screen_mode === 'smart_notification' ? (context.active_order_id ?? undefined) : undefined
  const incomingOrder = state.orders.find((o) => o.id === incoming)
  const lastSpoken = incoming ?? (state.scenario?.semifinal ? state.lastSpokenOrderId : undefined)
  const orders = (recorded ?? rankedOrders(state)).map((o) => ({
    id: o.id,
    revision: o.bidAttempt ?? 0,
    price: o.price,
  }))
  return {
    generation: state.generation,
    orderId: state.scenario?.semifinal ? lastSpoken : (context.active_order_id ?? undefined),
    ...(incomingOrder
      ? {
          spokenOffer: {
            id: incomingOrder.id,
            revision: incomingOrder.bidAttempt ?? 0,
            price: incomingOrder.price,
          },
        }
      : state.lastSpokenOffer
        ? { spokenOffer: state.lastSpokenOffer }
        : {}),
    mode: context.screen_mode,
    activeOffer: state.scenario?.semifinal
      ? Boolean(lastSpoken && context.order_actions_enabled)
      : ['smart_notification', 'recommendation'].includes(context.screen_mode),
    orders,
  }
}

// Model tool arguments never enter this function. Only the provider's final
// transcription is parsed, against the snapshot captured at speech onset.
export async function executeYandexCommand(
  text: string,
  binding: YandexBinding,
  signal: AbortSignal,
  getState: () => PhoneState,
  apply: (action: PhoneAction) => void,
  api = (import.meta.env.VITE_API_URL || '').replace(/\/$/, ''),
): Promise<YandexCommandResult> {
  signal = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  const reject = (message: string, silent = false): YandexCommandResult => ({ ok: false, message, silent })
  const currentContext = () => yandexVoiceContext(getState())
  const semifinal = Boolean(getState().scenario?.semifinal)
  const sameContext = () =>
    currentContext().screen_mode === binding.mode &&
    currentContext().active_order_id === (binding.orderId ?? null)
  if (signal.aborted || getState().generation !== binding.generation)
    return reject('Сессия уже завершена.', true)
  const addressed = /^дима(?:[\s,.:!?]+|$)/i.test(text.trim())
  if (!semifinal && !binding.activeOffer && !addressed) return reject('Нет обращения к помощнику', true)
  if (semifinal && !getState().running) return reject('Смена не идёт.', true)
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/^дима[\s,.:!?]*/, '')
    .replace(/[.!?]+$/, '')
    .trim()
  if (/^(стоп|остановись)$/.test(normalized)) return { ok: true, message: '', silent: true }
  if (!semifinal && !currentContext().order_actions_enabled)
    return reject('Сейчас действия с заказами недоступны.', true)
  if (/^повтори(?: заказ)?$/.test(normalized)) {
    if (binding.mode === 'feed' && (!semifinal || !binding.orderId))
      return { ...reject('Укажите номер заказа и повторите команду.'), clarification: true }
    return { ok: true, message: '', repeat: true, silent: true }
  }
  const intent = parseFastCommand(text)
  if (!intent.kind) return reject('Не понял команду. Повторите, указав заказ и действие.')
  const requiresOrder = ['accept', 'skip', 'bid', 'select', 'announce', 'suggest'].includes(intent.kind)
  if (requiresOrder && !currentContext().order_actions_enabled)
    return reject('Сейчас действия с заказами недоступны.', true)
  if (requiresOrder && !semifinal && !sameContext()) {
    const order = getState().orders.find((o) => o.id === binding.orderId)
    const unavailable =
      binding.orderId && (!order || order.status !== 'feed' || order.expires <= getState().time)
    return {
      ...reject(
        unavailable
          ? 'Этот заказ уже недоступен. Выберите другой.'
          : 'Контекст заказа изменился. Повторите команду.',
      ),
      clarification: true,
    }
  }
  if (
    requiresOrder &&
    binding.mode === 'feed' &&
    (!semifinal || !binding.orderId) &&
    intent.orderIndex === undefined
  ) {
    const revoked = getState().logs.find((l) => l.details?.event === 'offer_revoked')
    if (
      revoked &&
      getState().time >= revoked.at &&
      getState().time - revoked.at <= 3 &&
      revoked.details?.reason === 'order_unavailable'
    )
      return { ...reject('Этот заказ уже недоступен. Укажите другой заказ.'), clarification: true }
    return { ...reject('Укажите номер заказа и повторите команду.'), clarification: true }
  }
  const target = !requiresOrder
    ? undefined
    : intent.orderIndex === undefined
      ? (binding.spokenOffer ?? binding.orders.find((o) => o.id === binding.orderId))
      : binding.orders[intent.orderIndex - 1]
  const valid = () => {
    const state = getState(),
      order = state.orders.find((o) => o.id === target?.id)
    return (
      !signal.aborted &&
      state.generation === binding.generation &&
      (!requiresOrder ||
        (!state.activeId &&
          !state.orders.some((o) => o.status === 'bid') &&
          (semifinal ? state.running : sameContext()))) &&
      (!target ||
        Boolean(
          order &&
          order.status === 'feed' &&
          order.expires > state.time &&
          (order.bidAttempt ?? 0) === target.revision &&
          order.price === target.price &&
          estimate(order, state.settings).fits,
        )) &&
      (semifinal ||
        !requiresOrder ||
        !binding.activeOffer ||
        (state.modalId === binding.orderId &&
          state.modalUntil !== undefined &&
          state.time < state.modalUntil))
    )
  }
  if (!valid()) return reject('Заказ или голосовая сессия уже изменились. Повторите команду.')
  const mutation = ['accept', 'skip', 'bid'].includes(intent.kind)
  if ((mutation || ['select', 'announce', 'suggest'].includes(intent.kind)) && !target)
    return { ...reject('Укажите номер заказа из текущей ленты.'), clarification: true }
  let token = ''
  const post = async (path: string, body: unknown) => {
    const response = await fetch(api + '/api/v1/simulation/voice/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
    if (!response.ok) throw new Error('Не удалось проверить команду на Go-сервере. Действие не выполнено.')
    return response.json()
  }
  try {
    let decision: VoiceDecision | undefined
    if (mutation && target) {
      let canonical = intent.kind === 'accept' ? 'прими' : 'пропусти'
      if (intent.kind === 'bid') {
        const price = intent.bidChange
          ? Math.round(
              target.price * (intent.bidChange.unit === 'percent' ? 1 + intent.bidChange.value / 100 : 1) +
                (intent.bidChange.unit === 'rubles' ? intent.bidChange.value : 0),
            )
          : intent.price
        const increase = price - target.price
        if (!Number.isSafeInteger(increase) || increase <= 0 || increase > 100000)
          return reject('Назовите положительную надбавку к цене заказа.')
        canonical = `повысь цену на ${increase} рублей`
      }
      const lease = (await post('offers', {
        order_id: target.id,
        generation: binding.generation,
        revision: target.revision,
        price: target.price,
        narration: '',
      })) as { token: string }
      token = lease.token
      if (!valid()) return reject('Заказ уже изменился. Действие не выполнено.')
      decision = (await post('commands', {
        token,
        request_id: crypto.randomUUID(),
        text: canonical,
      })) as VoiceDecision
      if (
        !valid() ||
        decision.order_id !== target.id ||
        decision.generation !== binding.generation ||
        decision.revision !== target.revision ||
        decision.action !== { accept: 'ACCEPT', skip: 'SKIP', bid: 'INCREASE' }[intent.kind]
      )
        return reject('Команда больше не актуальна. Действие не выполнено.')
    }
    if (!valid()) return reject('Сессия завершена. Действие не выполнено.')
    const action: PhoneAction = {
      type: 'command',
      text,
      generation: binding.generation,
      orderId: target?.id,
      commandId: decision?.command_id,
      expectedRevision: decision?.revision,
      intent: decision ? { kind: intent.kind, price: decision.price ?? 0, pickup_m: 0 } : intent,
      bidDelayRoll: Math.random(),
    }
    const state = getState(),
      next = phoneReducer(state, action)
    if (next === state) return reject('Заказ уже недоступен. Действие не выполнено.')
    // Apply the exact action/roll evaluated above; the reducer checks it again.
    if (
      intent.kind === 'accept' &&
      (next.activeId !== target?.id || next.orders.find((o) => o.id === target?.id)?.status !== 'accepted')
    )
      return reject('Не удалось принять заказ. Действие не выполнено.')
    apply(action)
    const message = next.logs.find(
      (log) => log.kind === 'assistant' && log.id > (state.logs[0]?.id ?? 0),
    )?.text
    return { ok: true, message: message ?? 'Команда выполнена.' }
  } finally {
    if (token)
      void fetch(api + '/api/v1/simulation/voice/offers', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(3000),
      }).catch(() => {})
  }
}
