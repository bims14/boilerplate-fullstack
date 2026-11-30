// Package simulation reads bounded CSV samples for the browser-local dispatch sandbox.
package simulation

import (
	"boilerplate/internal/modules/drivee"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
	"time"
)

type Order struct {
	ID          string          `json:"id"`
	At          int             `json:"at"`
	From        int             `json:"from"`
	To          int             `json:"to"`
	Distance    float64         `json:"distance"`
	Duration    int             `json:"duration"`
	Price       float64         `json:"price"`
	Recommended float64         `json:"recommended"`
	Market      *CityPriceRange `json:"market,omitempty"`
}
type Zone struct {
	ID     int `json:"id"`
	Demand int `json:"demand"`
}
type Driver struct {
	ID   string `json:"id"`
	Zone int    `json:"zone"`
}
type Source struct {
	Name    string `json:"name"`
	Sampled int    `json:"sampled"`
	Bytes   int64  `json:"bytes"`
}
type Dataset struct {
	OfferPolicy          drivee.OfferPolicy `json:"offerPolicy"`
	Start                string             `json:"start"`
	Duration             int                `json:"duration"`
	Orders               []Order            `json:"orders"`
	Zones                []Zone             `json:"zones"`
	Drivers              []Driver           `json:"drivers"`
	Distances            map[string]float64 `json:"distances"`
	Sources              []Source           `json:"sources"`
	ReactionSeconds      int                `json:"reactionSeconds"`
	HistoricalAcceptance float64            `json:"historicalAcceptance"`
	HistoricalBidPrice   float64            `json:"historicalBidPrice"`
}

type row map[string]string

func number(r row, k string) float64        { v, _ := strconv.ParseFloat(r[k], 64); return v }
func integer(r row, k string) int           { return int(number(r, k)) }
func timestamp(s string) (time.Time, error) { return time.Parse("2006-01-02 15:04:05", s) }

// scan never loads a whole file: feed_snapshots.csv alone is several gigabytes.
func scan(dir, name string, limit int, visit func(row) error) (Source, error) {
	source := Source{Name: name + ".csv"}
	f, err := os.Open(filepath.Join(dir, source.Name))
	if err != nil {
		return source, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return source, err
	}
	source.Bytes = info.Size()
	reader := csv.NewReader(f)
	header, err := reader.Read()
	if err != nil {
		return source, err
	}
	for source.Sampled < limit {
		values, err := reader.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return source, fmt.Errorf("%s: %w", source.Name, err)
		}
		r := row{}
		for i, k := range header {
			r[k] = values[i]
		}
		if err := visit(r); err != nil {
			return source, fmt.Errorf("%s row %d: %w", source.Name, source.Sampled+2, err)
		}
		source.Sampled++
	}
	return source, nil
}

func Load(dir string) (*Dataset, error) {
	d := &Dataset{OfferPolicy: drivee.DefaultOfferPolicy(), Distances: map[string]float64{}, Orders: []Order{}, Drivers: []Driver{}, Zones: []Zone{}, ReactionSeconds: 5}
	var start time.Time
	zoneDemand := map[int]int{}
	driverZones := map[string]int{}
	driverIDs := []string{}
	reactions := []int{}
	accepted, notifications := 0, 0
	bidTotal, bidCount := 0.0, 0
	sources := []struct {
		name  string
		limit int
		visit func(row) error
	}{
		{"orders", 8000, func(r row) error {
			at, err := timestamp(r["created_ts"])
			if err != nil {
				return err
			}
			if start.IsZero() {
				start = at.Truncate(time.Hour)
				d.Start = start.Format("2006-01-02T15:04:05")
			}
			offset := int(at.Sub(start).Seconds())
			if offset < 0 {
				return fmt.Errorf("orders must start with the earliest timestamp")
			}
			if offset <= 3600 {
				price := number(r, "passenger_price")
				d.Orders = append(d.Orders, Order{
					ID: r["order_id"], At: offset, From: integer(r, "from_zone"), To: integer(r, "to_zone"),
					Distance: number(r, "trip_distance_m") / 1000, Duration: max(1, integer(r, "trip_duration_s")),
					Price: price, Recommended: price,
				})
			}
			return nil
		}},
		{"zone_distances", 10000, func(r row) error {
			a, b := integer(r, "zone_a"), integer(r, "zone_b")
			d.Distances[fmt.Sprintf("%d:%d", a, b)] = number(r, "distance_km")
			zoneDemand[a] += 0
			zoneDemand[b] += 0
			return nil
		}},
		{"zone_demand", 60000, func(r row) error {
			at, err := timestamp(r["slot_start"])
			if err != nil {
				return err
			}
			if !at.Before(start) && at.Before(start.Add(time.Hour)) {
				zoneDemand[integer(r, "zone")] += integer(r, "orders")
			}
			return nil
		}},
		{"shifts", 2000, func(r row) error {
			if len(driverIDs) < 100 {
				driverIDs = append(driverIDs, r["driver_id"])
			}
			return nil
		}},
		{"feed_snapshots", 12000, func(r row) error {
			if _, ok := driverZones[r["driver_id"]]; !ok {
				driverZones[r["driver_id"]] = integer(r, "driver_zone")
			}
			return nil
		}},
		{"bids", 12000, func(r row) error { bidTotal += number(r, "bid_price"); bidCount++; return nil }},
		{"smart_notifications", 12000, func(r row) error {
			notifications++
			if r["status"] == "accept" {
				accepted++
			}
			sent, e1 := timestamp(r["sent_ts"])
			reaction, e2 := timestamp(r["reaction_ts"])
			if e1 == nil && e2 == nil {
				seconds := int(reaction.Sub(sent).Seconds())
				if seconds > 0 && seconds < 60 {
					reactions = append(reactions, seconds)
				}
			}
			return nil
		}},
	}
	for _, s := range sources {
		meta, err := scan(dir, s.name, s.limit, s.visit)
		if err != nil {
			return nil, err
		}
		d.Sources = append(d.Sources, meta)
	}
	if len(d.Orders) == 0 {
		return nil, fmt.Errorf("orders.csv has no orders in the first hour")
	}
	market, err := loadCityMarket(dir, start, d.OfferPolicy.MaxBidIncrease)
	if err != nil {
		return nil, err
	}
	if len(market.orders) > 0 {
		d.Start = market.start.Format("2006-01-02T15:04:05")
		d.Orders = market.orders
		for zone := range zoneDemand {
			zoneDemand[zone] = market.demand[zone]
		}
		for zone, orders := range market.demand {
			zoneDemand[zone] = orders
		}
	}
	sort.Slice(d.Orders, func(i, j int) bool { return d.Orders[i].At < d.Orders[j].At })
	d.Duration = min(3600, d.Orders[len(d.Orders)-1].At)
	for id, demand := range zoneDemand {
		d.Zones = append(d.Zones, Zone{id, demand})
	}
	sort.Slice(d.Zones, func(i, j int) bool { return d.Zones[i].ID < d.Zones[j].ID })
	seen := map[string]bool{}
	for _, id := range driverIDs {
		if zone, ok := driverZones[id]; ok && !seen[id] {
			d.Drivers = append(d.Drivers, Driver{id, zone})
			seen[id] = true
		}
	}
	if len(reactions) > 0 {
		sort.Ints(reactions)
		d.ReactionSeconds = max(2, min(12, reactions[len(reactions)/2]))
	}
	if notifications > 0 {
		d.HistoricalAcceptance = math.Round(float64(accepted)/float64(notifications)*1000) / 10
	}
	if bidCount > 0 {
		d.HistoricalBidPrice = math.Round(bidTotal / float64(bidCount))
	}
	return d, nil
}

func DataDir() string {
	if dir := os.Getenv("SIMULATION_DATA_DIR"); dir != "" {
		return dir
	}
	return findDataDir(".")
}

func findDataDir(base string) string {
	const fallback = "data/drivee_test_data"
	for _, dir := range []string{
		fallback,
		"backend/data/drivee_test_data",
		"../drivee_case_data/data",
		"../../drivee_case_data/data",
	} {
		path := filepath.Join(base, dir)
		if hasSimulationData(path) {
			return path
		}
	}
	return filepath.Join(base, fallback)
}

func hasSimulationData(dir string) bool {
	for _, name := range []string{
		"bids.csv", "feed_snapshots.csv", "orders.csv", "shifts.csv",
		"smart_notifications.csv", "zone_demand.csv", "zone_distances.csv",
	} {
		info, err := os.Stat(filepath.Join(dir, name))
		if err != nil || !info.Mode().IsRegular() {
			return false
		}
	}
	return true
}

// NewHandler caches the bounded, immutable dataset. Simulation sessions stay in each browser.
func NewHandler(dir string) http.HandlerFunc {
	var mu sync.Mutex
	var payload []byte
	return func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if payload == nil {
			d, err := Load(dir)
			if err != nil {
				w.WriteHeader(http.StatusServiceUnavailable)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": "Не удалось загрузить CSV. Проверьте SIMULATION_DATA_DIR и наличие семи файлов."})
				return
			}
			payload, _ = json.Marshal(d)
		}
		w.Header().Set("Cache-Control", "private, max-age=60")
		_, _ = w.Write(payload)
	}
}
