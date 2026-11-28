import type { History, Scenario, World } from './engine'
function point(zone: string, zones: string[]): [number, number] {
  const n = zones.indexOf(zone)
  if (n < 0) return [300, 130]
  const angle = n * 2.3999632297,
    r = 0.2 + 0.8 * Math.sqrt(n / Math.max(1, zones.length - 1))
  return [300 + Math.cos(angle) * r * 235, 130 + Math.sin(angle) * r * 98]
}
export function ZoneMap({
  scenario: s,
  world: w,
  time,
  color,
}: {
  scenario: Scenario
  world: World | History
  time: number
  color: 'history' | 'baseline' | 'smart'
}) {
  const colorValue = { history: '#8d998b', baseline: '#769bc5', smart: '#83a44c' }[color]
  let location = point(w.zone, s.zones)
  if (w.movement) {
    const from = point(w.movement.from, s.zones),
      to = point(w.movement.to, s.zones),
      p = Math.min(1, Math.max(0, (time - w.movement.start) / w.movement.duration))
    location = [from[0] + (to[0] - from[0]) * p, from[1] + (to[1] - from[1]) * p]
  }
  const o = s.orders.find((o) => o.id === w.current),
    target = o ? point(w.phase === 'trip' ? o.to : o.from, s.zones) : null
  const available = s.orders.filter(
    (o) =>
      o.at <= time &&
      time - o.at < 180 &&
      (o.cancelAt === undefined || o.cancelAt > time) &&
      (o.competitorAt === undefined || o.competitorAt > time),
  )
  const counts = new Map<string, number>()
  for (const order of available) counts.set(order.from, (counts.get(order.from) || 0) + 1)
  return (
    <div className="lab-zone-map">
      <svg viewBox="0 0 600 260" role="img" aria-label={`Условная схема зон, водитель в зоне ${w.zone}`}>
        <defs>
          <pattern id={`lab-grid-${color}`} width="25" height="25" patternUnits="userSpaceOnUse">
            <path d="M25 0H0V25" fill="none" stroke="#e2e8dc" strokeWidth="0.7" />
          </pattern>
        </defs>
        <rect width="600" height="260" fill="#f0f4eb" />
        <rect width="600" height="260" fill={`url(#lab-grid-${color})`} />
        {s.zones.map((zone) => {
          const [x, y] = point(zone, s.zones),
            n = counts.get(zone) || 0
          return (
            <g key={zone}>
              <circle
                cx={x}
                cy={y}
                r={8 + Math.min(13, n * 1.4)}
                fill={n ? '#c5d7a6' : '#e5ebdf'}
                opacity="0.8"
              />
              <text x={x} y={y + 3.5} textAnchor="middle" fill="#92a083" fontSize="9">
                {zone}
              </text>
            </g>
          )
        })}
        {target && (
          <line
            x1={location[0]}
            y1={location[1]}
            x2={target[0]}
            y2={target[1]}
            stroke={colorValue}
            strokeWidth="2.5"
            strokeDasharray="6 4"
          />
        )}
        <circle cx={location[0]} cy={location[1]} r="19" fill={colorValue} opacity="0.18" />
        <circle cx={location[0]} cy={location[1]} r="11" fill="white" stroke={colorValue} strokeWidth="3" />
        <path
          d={`M${location[0] - 5} ${location[1] + 1}l2-5h6l2 5v5H${location[0] - 5}Z`}
          stroke={colorValue}
          fill="none"
          strokeWidth="1.5"
        />
        <text x="14" y="244" fill="#9da892" fontSize="10">
          57 зон · расположение условное
        </text>
      </svg>
    </div>
  )
}
