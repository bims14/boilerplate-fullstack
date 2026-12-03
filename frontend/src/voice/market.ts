export interface MarketContext {
  orders: number
  drivers: number
  slot: string
  low?: number
  typical?: number
  high?: number
  sample?: number
}

interface HistoricalOffer {
  id: string
  fromZone: string
  toZone: string
  price: number
  pickupKm: number
  pickupMin: number
  tripKm: number
  tripMin: number
  market: MarketContext | null
  economics?: { nextWait: number }
  expiresAt?: number
}

export interface MarketReplayFrame {
  at: number
  timestamp: string
  driverZone: string
  orders: HistoricalOffer[]
}
