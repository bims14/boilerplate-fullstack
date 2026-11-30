package simulation

import (
	"container/heap"
	"math"
	"sort"
	"strconv"
	"time"
)

// CityPriceRange describes observed completed prices for comparable orders.
type CityPriceRange struct {
	Low           float64 `json:"low"`
	Median        float64 `json:"median"`
	High          float64 `json:"high"`
	Sample        int     `json:"sample"`
	Slot          string  `json:"slot"`
	Orders        int     `json:"orders"`
	DriversInFeed int     `json:"driversInFeed"`
}

const (
	citySlot           = 15 * time.Minute
	cityWindow         = time.Hour
	minCityComparables = 25
	maxCityComparables = 80
)

type cityActivity struct{ orders, drivers int }

func (a cityActivity) pressure() float64 {
	return math.Log(float64(a.orders+1) / float64(a.drivers+1))
}

type cityContextKey struct {
	zone int
	slot time.Time
}

type cityContext struct {
	local                        cityActivity
	localPressure, totalPressure float64
	slot                         time.Time
}

type cityTrip struct {
	order   Order
	at      time.Time
	price   float64
	context cityContext
	logKm   float64
	logTime float64
	minute  int
}

func newCityTrip(order Order, at time.Time, price float64, context cityContext) cityTrip {
	return cityTrip{
		order: order, at: at, price: price, context: context,
		logKm: math.Log(order.Distance + .5), logTime: math.Log(float64(order.Duration + 60)),
		minute: at.Hour()*60 + at.Minute(),
	}
}

// Index the admissible distance window before scoring. Exact bounds still apply below.
type cityHistory [24]map[int][]cityTrip

func (history *cityHistory) add(trip cityTrip) {
	hour := trip.at.Hour()
	if (*history)[hour] == nil {
		(*history)[hour] = make(map[int][]cityTrip)
	}
	bucket := cityDistanceBucket(trip.logKm)
	(*history)[hour][bucket] = append((*history)[hour][bucket], trip)
}

func cityDistanceBucket(logDistance float64) int { return int(math.Floor(logDistance * 4)) }

type cityComparison struct{ score, price float64 }
type cityNeighbors []cityComparison

func (n cityNeighbors) Len() int           { return len(n) }
func (n cityNeighbors) Less(i, j int) bool { return n[i].score > n[j].score }
func (n cityNeighbors) Swap(i, j int)      { n[i], n[j] = n[j], n[i] }
func (n *cityNeighbors) Push(item any)     { *n = append(*n, item.(cityComparison)) }
func (n *cityNeighbors) Pop() any {
	last := len(*n) - 1
	item := (*n)[last]
	*n = (*n)[:last]
	return item
}

func priceCityTrip(target cityTrip, byHour cityHistory) *CityPriceRange {
	nearby := make(cityNeighbors, 0, maxCityComparables)
	firstBucket := cityDistanceBucket(target.logKm - .55)
	lastBucket := cityDistanceBucket(target.logKm + .55)
	for offset := -3; offset <= 3; offset++ {
		hour := byHour[(target.at.Hour()+offset+24)%24]
		for bucket := firstBucket; bucket <= lastBucket; bucket++ {
			prices := hour[bucket]
			for i := range prices {
				prior := &prices[i]
				distance := math.Abs(target.logKm - prior.logKm)
				duration := math.Abs(target.logTime - prior.logTime)
				if distance > .55 || duration > .55 {
					continue
				}
				dt := absCityMinute(target.minute - prior.minute)
				if dt > 180 {
					continue
				}
				score := 2*distance + 2*duration + float64(dt)/180 +
					.65*math.Abs(target.context.localPressure-prior.context.localPressure) +
					.35*math.Abs(target.context.totalPressure-prior.context.totalPressure)
				if target.order.From != prior.order.From {
					score += .85
				}
				if target.order.To != prior.order.To {
					score += .30
				}
				if len(nearby) < maxCityComparables {
					heap.Push(&nearby, cityComparison{score, prior.price})
				} else if score < nearby[0].score {
					nearby[0] = cityComparison{score, prior.price}
					heap.Fix(&nearby, 0)
				}
			}
		}
	}
	if len(nearby) < minCityComparables {
		return nil
	}
	fares := make([]float64, len(nearby))
	for i := range fares {
		fares[i] = nearby[i].price
	}
	sort.Float64s(fares)
	quantile := func(p float64) float64 {
		pos := p * float64(len(fares)-1)
		idx := int(pos)
		return math.Round(fares[idx] + (pos-float64(idx))*(fares[min(idx+1, len(fares)-1)]-fares[idx]))
	}
	return &CityPriceRange{
		Low: quantile(.25), Median: quantile(.50), High: quantile(.75), Sample: len(fares),
		Slot:   target.context.slot.Format("2006-01-02T15:04:05"),
		Orders: target.context.local.orders, DriversInFeed: target.context.local.drivers,
	}
}

func absCityMinute(delta int) int {
	if delta < 0 {
		delta = -delta
	}
	return min(delta, 1440-delta)
}

type cityMarketWindow struct {
	start  time.Time
	orders []Order
	demand map[int]int
}

// The city view plays a later hour so only completed trips available before
// the replay are used to estimate prices. Short fixture datasets retain the first hour.
func loadCityMarket(dir string, first time.Time, maxIncrease float64) (cityMarketWindow, error) {
	var window cityMarketWindow
	trainEnd := first.Truncate(24*time.Hour).AddDate(0, 0, 14)
	start := trainEnd.AddDate(0, 0, 3).Add(15 * time.Hour)
	end := start.Add(cityWindow)

	local := map[cityContextKey]cityActivity{}
	total := map[time.Time]cityActivity{}
	demand := map[int]int{}
	_, err := streamTable(dir, "zone_demand", func(r row) (bool, error) {
		if r["drivers_in_feed"] == "" {
			return false, nil
		}
		at, e := timestamp(r["slot_start"])
		if e != nil {
			return false, e
		}
		orders, e1 := strconv.Atoi(r["orders"])
		drivers, e2 := strconv.Atoi(r["drivers_in_feed"])
		if e1 != nil || e2 != nil || orders < 0 || drivers < 0 {
			return false, nil
		}
		zone := integer(r, "zone")
		local[cityContextKey{zone, at}] = cityActivity{orders, drivers}
		all := total[at]
		total[at] = cityActivity{all.orders + orders, all.drivers + drivers}
		if !at.Before(start) && at.Before(end) {
			demand[zone] += orders
		}
		return false, nil
	})
	if err != nil || len(demand) == 0 {
		return window, err
	}
	context := func(zone int, at time.Time) (cityContext, bool) {
		slot := at.Truncate(citySlot).Add(-citySlot)
		a, ok := local[cityContextKey{zone, slot}]
		if !ok {
			return cityContext{}, false
		}
		return cityContext{a, a.pressure(), total[slot].pressure(), slot}, true
	}
	won := map[string]float64{}
	_, err = streamTable(dir, "bids", func(r row) (bool, error) {
		if r["outcome"] != "done" || r["order_id"] == "" {
			return false, nil
		}
		done, e := timestamp(r["done_ts"])
		if e != nil || !done.Before(trainEnd) {
			return false, nil
		}
		if price := number(r, "bid_price"); price > 0 && !math.IsInf(price, 0) && !math.IsNaN(price) {
			won[r["order_id"]] = price
		}
		return false, nil
	})
	if err != nil || len(won) < minCityComparables {
		return window, err
	}

	var training cityHistory
	var targets []cityTrip
	const stampFormat = "2006-01-02 15:04:05"
	startStamp, endStamp, trainEndStamp := start.Format(stampFormat), end.Format(stampFormat), trainEnd.Format(stampFormat)
	_, err = streamTable(dir, "orders", func(r row) (bool, error) {
		stamp := r["created_ts"]
		if stamp >= endStamp {
			return true, nil
		}
		paid, done := won[r["order_id"]]
		if stamp < startStamp && (stamp >= trainEndStamp || !done || r["status"] != "done" || number(r, "final_price") != paid) {
			return false, nil
		}
		at, e := timestamp(stamp)
		if e != nil {
			return false, e
		}
		o := Order{
			ID: r["order_id"], From: integer(r, "from_zone"), To: integer(r, "to_zone"),
			Price: number(r, "passenger_price"), Distance: number(r, "trip_distance_m") / 1000,
			Duration: integer(r, "trip_duration_s"),
		}
		if o.ID == "" || !(o.Price > 0) || math.IsInf(o.Price, 0) ||
			!(o.Distance > 0) || math.IsInf(o.Distance, 0) || o.Duration <= 0 {
			return false, nil
		}
		state, hasContext := context(o.From, at)
		if at.Before(trainEnd) {
			if hasContext {
				training.add(newCityTrip(o, at, paid, state))
			}
		} else if !at.Before(start) {
			o.At = int(at.Sub(start) / time.Second)
			o.Recommended = o.Price
			targets = append(targets, newCityTrip(o, at, 0, state))
		}
		return false, nil
	})
	if err != nil || len(targets) == 0 {
		return window, err
	}

	window = cityMarketWindow{start: start, demand: demand, orders: make([]Order, 0, len(targets))}
	for _, target := range targets {
		o := target.order
		if _, ok := local[cityContextKey{o.From, target.context.slot}]; ok {
			o.Market = priceCityTrip(target, training)
			if o.Market != nil && o.Price < o.Market.Low {
				atLowerEdge := math.Ceil(o.Market.Low/10) * 10
				o.Recommended = max(o.Price, min(atLowerEdge, math.Round(o.Price*(1+maxIncrease))))
			}
		}
		window.orders = append(window.orders, o)
	}
	return window, nil
}
