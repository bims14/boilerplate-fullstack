import type { PhoneOrder, PhoneState } from './model'
import { RouteMap } from './RouteMap'

export function TripMap({ order, phase }: { order: PhoneOrder; phase: PhoneState['phase'] }) {
  // Uploaded scenarios have zones, so retain their schematic route rather than inventing coordinates.
  if (order.market !== undefined) return <RouteMap order={order} showTitle={false} />
  const ride = phase === 'trip'
  const x = phase === 'pickup' ? 42.11 : ride ? 140 : 107
  const y = phase === 'pickup' ? 109.37 : ride ? 215 : 182
  const number = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 1 })
  return (
    <svg
      className="phone-trip-route-map"
      viewBox="0 0 390 547"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label={`Маршрут: ${order.from} — ${order.to}`}
    >
      <image href="/voice/navigation/trip-map.png" x="-136.2" y="-150.5" width="583.2" height="722.88" />
      {!ride && (
        <image
          href="/voice/navigation/trip-pickup-underlay.svg"
          x="36.23"
          y="103.22"
          width="95.06"
          height="102.26"
        />
      )}
      <image
        href="/voice/navigation/trip-route-underlay.svg"
        x="124.79"
        y="198.98"
        width="219.62"
        height="273.332"
      />
      {!ride && (
        <image
          href="/voice/navigation/trip-pickup-route.svg"
          x="37.68"
          y="104.67"
          width="92.16"
          height="99.36"
        />
      )}
      <image
        href="/voice/navigation/trip-ride-route.svg"
        x="126.24"
        y="200.43"
        width="216.72"
        height="270.432"
      />
      <rect x="117.04" y="191.23" width="22" height="22" rx="9.778" fill="#29a2ff" />
      <text x="128.04" y="207" textAnchor="middle" fill="white" fontSize="13.444">
        A
      </text>
      <rect x="233.68" y="403.34" width="22" height="22" rx="9.778" fill="#09a216" />
      <text x="244.68" y="419" textAnchor="middle" fill="white" fontSize="13.444">
        B
      </text>
      {phase !== 'waiting' && (
        <g transform={`translate(${ride ? 256.75 : 65.9},${ride ? 321.22 : 114.14})`}>
          <rect width="58" height="48" rx="4" fill={ride ? '#09a216' : '#29a2ff'} />
          <text x="5" y="19" fill="white" fontSize="14">
            {number(ride ? order.tripMin : order.pickupMin)} мин
          </text>
          <text x="5" y="39" fill="white" fontSize="14">
            {number(ride ? order.tripKm : order.pickupKm)} км
          </text>
        </g>
      )}
      <g transform={`translate(${x},${y})`}>
        <circle r="12" fill="white" stroke={ride ? '#09a216' : '#29a2ff'} strokeWidth="2" />
        <image href="/voice/navigation/trip-car.svg" x="-4.63125" y="-4.225" width="9.2625" height="8.45" />
      </g>
    </svg>
  )
}
