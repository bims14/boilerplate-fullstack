import { useEffect, useMemo, useRef, useState } from 'react'
import { Crosshair, Layers, Map as MapIcon, Minus, Plus } from 'lucide-react'
import { CENTER, driverPoint, position, type Dataset, type Point, type State } from './engine'

interface GLMap {
  destroy(): void
  on(event: string, cb: () => void): void
  setCenter(point: Point): void
  setZoom(zoom: number): void
  getZoom(): number
}
interface GLObject {
  destroy(): void
  setCoordinates(point: Point): void
  setContent(html: HTMLElement): void
}
interface MapGL {
  Map: new (container: HTMLElement, options: Record<string, unknown>) => GLMap
  HtmlMarker: new (map: GLMap, options: Record<string, unknown>) => GLObject
  Polyline: new (map: GLMap, options: Record<string, unknown>) => { destroy(): void }
}
declare global {
  interface Window {
    mapgl?: MapGL
  }
}
let library: Promise<MapGL> | undefined
function loadMap(): Promise<MapGL> {
  if (window.mapgl) return Promise.resolve(window.mapgl)
  if (!library)
    library = new Promise<MapGL>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://mapgl.2gis.com/api/js/v1'
      const timer = window.setTimeout(() => reject(new Error('2ГИС не ответил')), 15000)
      script.onload = () => {
        clearTimeout(timer)
        if (window.mapgl) resolve(window.mapgl)
        else reject(new Error('MapGL недоступен'))
      }
      script.onerror = () => {
        clearTimeout(timer)
        reject(new Error('Не удалось загрузить 2ГИС'))
      }
      document.head.append(script)
    }).catch((err) => {
      library = undefined
      throw err
    })
  return library
}
const project = (p: Point) => [500 + (p[0] - CENTER[0]) * 3600, 360 - (p[1] - CENTER[1]) * 7900]
const carIcon =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m5 7 2-4h10l2 4 2 3v7H3v-7l2-3Z"/><path d="M5 7h14M7 12h.01M17 12h.01M5 17v3M19 17v3"/></svg>'
export function SimulationMap({
  data,
  state,
  selected,
  onSelect,
}: {
  data: Dataset
  state: State
  selected: string | null
  onSelect: (id: string) => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<GLMap | null>(null)
  const api = useRef<MapGL | null>(null)
  const objects = useRef(new Map<string, GLObject>())
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [schematic, setSchematic] = useState(false)
  const [demand, setDemand] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const onSelectRef = useRef(onSelect)
  useEffect(() => {
    onSelectRef.current = onSelect
  }, [onSelect])
  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    setStatus('loading')
    const key = import.meta.env.VITE_2GIS_API_KEY
    if (!key) {
      setStatus('error')
      return
    }
    loadMap()
      .then((gl) => {
        if (disposed || !container.current) return
        api.current = gl
        const instance = new gl.Map(container.current, {
          center: CENTER,
          zoom: 12,
          key,
          lang: 'ru',
          zoomControl: false,
        })
        map.current = instance
        timer = window.setTimeout(() => {
          if (!disposed) setStatus('error')
        }, 20000)
        instance.on('styleload', () => {
          if (!disposed) {
            clearTimeout(timer)
            setStatus('ready')
          }
        })
        instance.on('error', () => {
          if (!disposed) {
            clearTimeout(timer)
            setStatus('error')
          }
        })
      })
      .catch(() => {
        if (!disposed) setStatus('error')
      })
    const markers = objects.current
    return () => {
      disposed = true
      clearTimeout(timer)
      markers.forEach((o) => o.destroy())
      markers.clear()
      map.current?.destroy()
      map.current = null
    }
  }, [attempt])

  const visibleOrders = useMemo(
    () => state.orders.filter((o) => o.status === 'waiting' || o.status === 'offered').slice(-100),
    [state.orders],
  )
  useEffect(() => {
    if (status !== 'ready' || !map.current || !api.current || schematic) return
    const instance = map.current,
      gl = api.current,
      wanted = new Set<string>()
    function upsert(id: string, point: Point, element: HTMLElement) {
      wanted.add(id)
      const existing = objects.current.get(id)
      if (existing) {
        existing.setCoordinates(point)
        existing.setContent(element)
      } else
        objects.current.set(
          id,
          new gl.HtmlMarker(instance, { coordinates: point, html: element, anchor: [0, 0] }),
        )
    }
    if (demand)
      for (const z of data.zones) {
        const el = document.createElement('span')
        el.className = 'zone-pin'
        el.textContent = String(z.id)
        el.style.setProperty('--heat', String(Math.min(0.45, 0.06 + z.demand / 100)))
        el.title = `Зона ${z.id} · спрос за окно: ${z.demand}`
        upsert(`zone-${z.id}`, position(z.id), el)
      }
    for (const o of visibleOrders) {
      const el = document.createElement('span')
      el.className = `order-pin ${o.status}`
      el.textContent = '•'
      el.title = `Заказ #${o.id}: ${o.price} ₽`
      upsert(`order-${o.id}`, position(o.from), el)
    }
    for (const d of state.drivers) {
      const el = document.createElement('button')
      el.className = `car-pin ${d.status} ${d.id === selected ? 'selected' : ''}`
      el.innerHTML = carIcon
      el.setAttribute('aria-label', `Выбрать водителя ${d.name}`)
      el.title = d.name
      el.onclick = () => onSelectRef.current(d.id)
      upsert(d.id, driverPoint(d, state, data), el)
    }
    objects.current.forEach((o, id) => {
      if (!wanted.has(id)) {
        o.destroy()
        objects.current.delete(id)
      }
    })
    const d = state.drivers.find((d) => d.id === selected),
      order = state.orders.find((o) => o.id === d?.orderId)
    const line =
      d && order
        ? new gl.Polyline(instance, {
            coordinates: [driverPoint(d, state, data), position(d.status === 'trip' ? order.to : order.from)],
            color: '#397d56',
            width: 4,
          })
        : null
    return () => line?.destroy()
  }, [state, data, status, selected, demand, schematic, visibleOrders])
  useEffect(() => {
    if (schematic) {
      objects.current.forEach((o) => o.destroy())
      objects.current.clear()
    }
  }, [schematic])
  const fallback = schematic || status !== 'ready'
  return (
    <div className="map-shell">
      <div ref={container} className="map-canvas" style={{ visibility: fallback ? 'hidden' : 'visible' }} />
      {fallback && (
        <svg
          className="schematic"
          viewBox="0 0 1000 720"
          role="img"
          aria-label="Условная схема зон и движения водителей"
        >
          <defs>
            <pattern id="grid" width="45" height="45" patternUnits="userSpaceOnUse">
              <path d="M 45 0 L 0 0 0 45" fill="none" stroke="#dce2da" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="1000" height="720" fill="#eef1eb" />
          <rect width="1000" height="720" fill="url(#grid)" />
          <path
            d="M910 -50 C650 140 1010 300 820 480 S710 700 800 790"
            fill="none"
            stroke="#cfdee0"
            strokeWidth="95"
          />
          <text x="840" y="390" fill="#849da2" fontSize="16" transform="rotate(65 840 390)">
            ЛЕНА
          </text>
          {demand &&
            data.zones.map((z) => {
              const [x, y] = project(position(z.id))
              return (
                <g key={z.id}>
                  <circle
                    cx={x}
                    cy={y}
                    r={20 + Math.min(16, z.demand / 3)}
                    fill="#a7c779"
                    opacity={0.15 + Math.min(0.4, z.demand / 120)}
                  />
                  <text x={x} y={y + 4} fontSize="11" textAnchor="middle" fill="#829277">
                    {z.id}
                  </text>
                </g>
              )
            })}
          {visibleOrders.map((o) => {
            const [x, y] = project(position(o.from))
            return (
              <circle
                key={o.id}
                cx={x}
                cy={y}
                r="6"
                fill={o.status === 'offered' ? '#d59640' : '#e48a55'}
                stroke="white"
                strokeWidth="2"
              >
                <title>
                  Заказ #{o.id} · {o.price} ₽
                </title>
              </circle>
            )
          })}
          {state.drivers.map((d) => {
            const [x, y] = project(driverPoint(d, state, data)),
              o = state.orders.find((o) => o.id === d.orderId)
            const target = o ? project(position(d.status === 'trip' ? o.to : o.from)) : null
            return (
              <g key={d.id}>
                {d.id === selected && target && (
                  <line
                    x1={x}
                    y1={y}
                    x2={target[0]}
                    y2={target[1]}
                    stroke="#428561"
                    strokeWidth="3"
                    strokeDasharray="7 5"
                  />
                )}
                <foreignObject x={x - 19} y={y - 19} width="42" height="42">
                  <button
                    className={`car-pin ${d.status} ${d.id === selected ? 'selected' : ''}`}
                    aria-label={`Выбрать водителя ${d.name}`}
                    onClick={() => onSelect(d.id)}
                    title={d.name}
                  >
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="m5 7 2-4h10l2 4 2 3v7H3v-7l2-3Z" />
                      <path d="M5 7h14M7 12h.01M17 12h.01M5 17v3M19 17v3" />
                    </svg>
                  </button>
                </foreignObject>
              </g>
            )
          })}
          <text x="500" y="650" textAnchor="middle" fill="#97a291" fontSize="13" letterSpacing="4">
            УСЛОВНОЕ РАСПОЛОЖЕНИЕ ЗОН
          </text>
        </svg>
      )}
      <div className="map-location">
        <span className="location-dot" />
        <div>
          <strong>Якутск</strong>
          <span>{fallback ? 'Условная схема зон' : 'Карта 2ГИС · условные зоны'}</span>
        </div>
        <span className="map-tag">57 зон</span>
      </div>
      <div className="map-tools">
        <button
          aria-label="Приблизить карту"
          disabled={fallback}
          onClick={() => map.current?.setZoom(map.current.getZoom() + 1)}
        >
          <Plus size={18} />
        </button>
        <button
          aria-label="Отдалить карту"
          disabled={fallback}
          onClick={() => map.current?.setZoom(map.current.getZoom() - 1)}
        >
          <Minus size={18} />
        </button>
        <button
          aria-label="В центр карты"
          disabled={fallback}
          onClick={() => {
            map.current?.setCenter(CENTER)
            map.current?.setZoom(12)
          }}
        >
          <Crosshair size={18} />
        </button>
      </div>
      <div className="map-layers">
        <button className={demand ? 'active' : ''} aria-pressed={demand} onClick={() => setDemand(!demand)}>
          <Layers size={16} /> Спрос по зонам
        </button>
        <button aria-pressed={schematic} onClick={() => setSchematic(!schematic)}>
          <MapIcon size={16} /> {schematic ? 'Карта 2ГИС' : 'Схема'}
        </button>
      </div>
      {!schematic && status !== 'ready' && (
        <div className="map-warning">
          {status === 'loading' ? (
            'Подключаем карту 2ГИС…'
          ) : (
            <>
              2ГИС недоступен. Симуляция работает на схеме.{' '}
              <button onClick={() => setAttempt(attempt + 1)}>Повторить</button>
            </>
          )}
        </div>
      )}
      <div className="map-legend">
        <span>
          <i className="legend-idle" />
          Свободен
        </span>
        <span>
          <i className="legend-trip" />В поездке
        </span>
        <span>
          <i className="legend-order" />
          Заказ
        </span>
      </div>
    </div>
  )
}
