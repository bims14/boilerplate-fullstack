import { initialPhone, type PhoneOrder, type PhoneState } from './model'
import type { ReplayUtterance, ReplayView } from './shiftReplayApi'

const emptyPhone = initialPhone()

export function makeReplayPhone(
  view: ReplayView | undefined,
  selectedId: string | undefined,
  tab: PhoneState['tab'],
  reply: ReplayUtterance | undefined,
): PhoneState {
  const running = Boolean(view?.started && !view.finished)
  const orders: PhoneOrder[] = []
  if (view && running) {
    const notifications = new Set(view.notifications.map((order) => order.order_id))
    const cards = new Map([...view.feed, ...view.notifications].map((order) => [order.order_id, order]))
    for (const [id, card] of cards) {
      if (view.decisions[id]) continue
      orders.push({
        id: String(id),
        from: 'Зона ' + card.from_zone,
        to: 'Зона ' + card.to_zone,
        customer: 'Пассажир',
        price: card.passenger_price,
        pickupKm: card.pickup_m / 1000,
        pickupMin: card.pickup_m / 1000 / 25 * 60,
        tripKm: card.trip_distance_m / 1000,
        tripMin: card.trip_duration_s / 60,
        comment: '',
        market: null,
        born: 0,
        expires: Infinity,
        status: 'feed',
        replay: {
          rate: card.rub_per_hour,
          suggestedBid: card.suggested_bid,
          notification: notifications.has(id),
        },
      })
    }
  }
  const recommendedId = reply?.action === 'recommend' && reply.order_id ? String(reply.order_id) : undefined
  return {
    ...emptyPhone,
    running,
    tab,
    orders,
    logs: reply ? [{ id: 1, at: 0, kind: 'assistant', text: reply.text, orderId: reply.order_id?.toString() }] : [],
    focusId: selectedId ?? recommendedId,
    modalId: selectedId && orders.some((order) => order.id === selectedId) ? selectedId : undefined,
    settings: {
      ...emptyPhone.settings,
      minPrice: view?.settings.min_price ?? 0,
      maxPickup: (view?.settings.max_pickup_m ?? 0) / 1000,
    },
    replay: { timestamp: view?.ts ?? '', recommendedId, finished: Boolean(view?.finished) },
  }
}
