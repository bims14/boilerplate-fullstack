import type { PhoneOrder } from './model'

export function RouteMap({
  order,
  smart = false,
  showTitle = true,
}: {
  order: PhoneOrder
  smart?: boolean
  showTitle?: boolean
}) {
  if (order.market !== undefined) {
    return (
      <div
        className="phone-order-map phone-zone-map"
        role="group"
        aria-label={`Зоны маршрута: ${order.from} — ${order.to}`}
      >
        <img className="phone-zone-map-image" src="/voice/order-map.svg" alt="" />
        <div className="phone-zone-map-shade" aria-hidden="true" />
        <svg
          className="phone-zone-map-line"
          viewBox="0 0 350 240"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path d="M75 160 L125 160 Q140 160 140 145 L140 110 Q140 95 155 95 L260 95" />
        </svg>
        {showTitle && (
          <h2 id="phone-offer-title" aria-label={`Заказ #${order.id}`}>
            {smart ? 'Смарт-уведомление' : 'Заказ'}
          </h2>
        )}
        <div className="phone-zone-map-stop pickup">
          <span>A</span>
          <strong>{order.from}</strong>
        </div>
        <div className="phone-zone-map-stop destination">
          <span>B</span>
          <strong>{order.to}</strong>
        </div>
        <span className="phone-zone-map-caption">Схема маршрута</span>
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
      {showTitle && (
        <h2 id="phone-offer-title" aria-label={`Заказ #${order.id}`}>
          {smart ? 'Смарт-уведомление' : 'Заказ'}
        </h2>
      )}
    </div>
  )
}
