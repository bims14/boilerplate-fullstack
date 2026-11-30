import type { PhoneOrder } from './model'
const layers = [
  { name: 'map-2', top: '0.55%', left: '0%' },
  { name: 'map-3', top: '0.55%', left: '0.27%' },
  { name: 'map-4', top: '1.1%', left: '0%' },
  { name: 'map-5', top: '2.21%', left: '13.24%' },
  { name: 'map-6', top: '2.21%', left: '14.86%' },
  { name: 'map-7', top: '2.49%', left: '0.27%' },
  { name: 'map-8', top: '2.49%', left: '0%' },
  { name: 'map-9', top: '6.91%', left: '2.7%' },
  { name: 'map-10', top: '14.09%', left: '1.35%' },
  { name: 'map-11', top: '2.76%', left: '11.62%' },
  { name: 'map-12', top: '14.36%', left: '11.89%' },
  { name: 'map-13', top: '16.85%', left: '11.62%' },
  { name: 'map-14', top: '17.13%', left: '1.62%' },
  { name: 'map-15', top: '14.64%', left: '1.08%' },
  { name: 'map-16', top: '2.76%', left: '0.81%' },
  { name: 'map-17', top: '2.49%', left: '0%' },
  { name: 'map-18', top: '11.33%', left: '1.62%' },
  { name: 'map-19', top: '14.64%', left: '0.27%' },
  { name: 'map-20', top: '17.4%', left: '0.27%' },
  { name: 'map-21', top: '15.47%', left: '0.27%' },
  { name: 'map-22', top: '15.75%', left: '1.08%' },
  { name: 'map-23', top: '15.75%', left: '0.81%' },
  { name: 'map-24', top: '15.19%', left: '0.27%' },
  { name: 'map-25', top: '18.23%', left: '0.27%' },
  { name: 'map-26', top: '3.87%', left: '0%' },
  { name: 'map-27', top: '4.14%', left: '0%' },
  { name: 'map-28', top: '8.56%', left: '0%' },
  { name: 'map-29', top: '8.84%', left: '0.27%' },
  { name: 'map-30', top: '4.97%', left: '0%' },
  { name: 'map-31', top: '4.42%', left: '0%' },
  { name: 'map-32', top: '6.35%', left: '0%' },
  { name: 'map-33', top: '11.6%', left: '5.41%' },
  { name: 'map-34', top: '16.02%', left: '0.54%' },
  { name: 'map-35', top: '16.3%', left: '1.08%' },
  { name: 'map-36', top: '8.56%', left: '0.27%' },
  { name: 'map-37', top: '4.97%', left: '0%' },
  { name: 'map-38', top: '10.5%', left: '0.54%' },
  { name: 'map-39', top: '8.29%', left: '12.16%' },
  { name: 'map-40', top: '7.73%', left: '0%' },
  { name: 'map-41', top: '8.29%', left: '0%' },
  { name: 'map-42', top: '16.3%', left: '0%' },
  { name: 'map-43', top: '15.75%', left: '0.27%' },
  { name: 'map-44', top: '17.13%', left: '1.89%' },
  { name: 'map-45', top: '17.68%', left: '0.27%' },
  { name: 'map-46', top: '17.13%', left: '0.27%' },
  { name: 'map-47', top: '19.06%', left: '0.27%' },
  { name: 'map-48', top: '16.3%', left: '0%' },
  { name: 'map-49', top: '16.85%', left: '0.27%' },
  { name: 'map-50', top: '8.01%', left: '0%' },
  { name: 'map-51', top: '14.36%', left: '0%' },
  { name: 'map-52', top: '16.57%', left: '0.27%' },
  { name: 'map-53', top: '13.26%', left: '12.43%' },
  { name: 'map-54', top: '17.4%', left: '12.7%' },
  { name: 'map-55', top: '8.56%', left: '0%' },
  { name: 'map-56', top: '29.28%', left: '18.92%' },
  { name: 'map-57', top: '15.75%', left: '0%' },
  { name: 'map-58', top: '15.75%', left: '19.19%' },
]
// Original Figma vector layers retain their intrinsic geometry.
export function RouteMap({ order, smart = false }: { order: PhoneOrder; smart?: boolean }) {
  if (order.market !== undefined) {
    return (
      <div className="phone-history-route">
        <h2 id="phone-offer-title" aria-label={`Заказ #${order.id}`}>
          {smart ? 'Смарт-уведомление' : 'Заказ'}
        </h2>
        <p>{order.from} → {order.to} · заказ №{order.id}</p>
      </div>
    )
  }
  return (
    <div className="phone-route-map" role="img" aria-label={`Маршрут заказа: ${order.from} — ${order.to}`}>
      <div className="phone-map-canvas" role="img" aria-label={`Маршрут заказа: ${order.from} — ${order.to}`}>
        <img src="/voice/map-base.svg" alt="" className="phone-map-layer" />
        {layers.map((layer) => (
          <img
            key={layer.name}
            src={`/voice/${layer.name}.svg`}
            alt=""
            className="phone-map-layer"
            style={{ top: layer.top, left: layer.left }}
          />
        ))}
        <img src="/voice/map-roads.svg" alt="" className="phone-map-layer" />
        <img src="/voice/map-route.svg" alt="" className="phone-map-layer" />
        <div className="phone-map-time pickup">
          <span>{order.pickupMin} мин</span>
          <span>{order.pickupKm.toLocaleString('ru-RU')} км</span>
          <img src="/voice/map-pickup-pointer.svg" alt="" />
        </div>
        <div className="phone-map-time trip">
          <span>{order.tripMin} мин</span>
          <span>{order.tripKm.toLocaleString('ru-RU')} км</span>
          <img src="/voice/map-trip-pointer.svg" alt="" />
        </div>
        <span className="phone-map-marker">А</span>
        <span className="phone-map-attribution">Правовые документы</span>
        <div className="phone-map-car">
          <img src="/voice/map-car-background.svg" alt="" />
          <img src="/voice/map-car.svg" alt="" />
        </div>
      </div>
      <h2 id="phone-offer-title" aria-label={`Заказ #${order.id}`}>
        {smart ? 'Смарт-уведомление' : 'Заказ'}
      </h2>
    </div>
  )
}
