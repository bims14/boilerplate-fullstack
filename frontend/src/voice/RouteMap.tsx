import type { PhoneOrder } from './model'

export function RouteMap({ order, smart = false }: { order: PhoneOrder; smart?: boolean }) {
  if (order.market !== undefined) {
    return (
      <div className="phone-history-route">
        <h2 id="phone-offer-title" aria-label={`Заказ #${order.id}`}>
          {smart ? 'Смарт-уведомление' : 'Заказ'}
        </h2>
        <p>
          {order.from} → {order.to} · заказ №{order.id}
        </p>
      </div>
    )
  }
  const number = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })
  return (
    <div className="phone-order-map" role="group" aria-label={`Маршрут заказа: ${order.from} — ${order.to}`}>
      <div className="phone-order-map-canvas">
        <img className="phone-order-map-base" src="/voice/order-map.svg" alt="" />
        <span className="phone-order-map-label saysar">Сайсарский</span>
        <span className="phone-order-map-label city">Якутск</span>
        <span className="phone-order-map-label district">Автодорожный</span>
        <span className="phone-order-map-label suburb">Пригородный</span>
        <img className="phone-order-map-route" src="/voice/order-route.svg" alt="" />
        <span className="phone-order-map-car">
          <img src="/voice/order-car-marker.svg" alt="" />
          <img src="/voice/order-car.svg" alt="" />
        </span>
        <span className="phone-order-map-point pickup">A</span>
        <span className="phone-order-map-point destination">B</span>
        <div className="phone-order-map-estimate pickup">
          <div>
            <span>{number(order.pickupMin)} мин</span>
            <span>{number(order.pickupKm)} км</span>
          </div>
          <img src="/voice/order-pickup-pointer.svg" alt="" />
        </div>
        <div className="phone-order-map-estimate destination">
          <div>
            <span>{number(order.tripMin)} мин</span>
            <span>{number(order.tripKm)} км</span>
          </div>
          <img src="/voice/order-trip-pointer.svg" alt="" />
        </div>
        <span className="phone-order-map-attribution">Правовые документы</span>
      </div>
      <h2 id="phone-offer-title" aria-label={`Заказ #${order.id}`}>
        {smart ? 'Смарт-уведомление' : 'Заказ'}
      </h2>
    </div>
  )
}
