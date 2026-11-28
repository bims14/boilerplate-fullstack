package simulation

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Shift struct {
	ID       string  `json:"id"`
	Driver   string  `json:"driver"`
	Start    string  `json:"start"`
	End      string  `json:"end"`
	Rides    int     `json:"rides"`
	Earnings float64 `json:"earnings"`
}
type MarketOrder struct {
	ID           string  `json:"id"`
	At           int     `json:"at"`
	From         string  `json:"from"`
	To           string  `json:"to"`
	Distance     float64 `json:"distance"`
	Duration     int     `json:"duration"`
	Price        float64 `json:"price"`
	CancelAt     *int    `json:"cancelAt,omitempty"`
	CompetitorAt *int    `json:"competitorAt,omitempty"`
}
type HistoricalBid struct {
	OrderID       string  `json:"orderId"`
	At            int     `json:"at"`
	AcceptAt      *int    `json:"acceptAt,omitempty"`
	DoneAt        *int    `json:"doneAt,omitempty"`
	PickupKm      float64 `json:"pickupKm"`
	PickupSeconds int     `json:"pickupSeconds"`
	Price         float64 `json:"price"`
	Outcome       string  `json:"outcome"`
	Source        string  `json:"source"`
}
type DemandSlot struct {
	Zone    string `json:"zone"`
	At      int    `json:"at"`
	Orders  int    `json:"orders"`
	Drivers int    `json:"drivers"`
}
type HistorySnapshot struct {
	At     int      `json:"at"`
	Zone   string   `json:"zone"`
	Orders []string `json:"orders"`
}
type ExperimentScenario struct {
	Shift         Shift              `json:"shift"`
	Duration      int                `json:"duration"`
	InitialZone   string             `json:"initialZone"`
	InitialZoneAt int                `json:"initialZoneAt"`
	Radius        float64            `json:"radius"`
	Orders        []MarketOrder      `json:"orders"`
	Bids          []HistoricalBid    `json:"bids"`
	Snapshots     []HistorySnapshot  `json:"snapshots"`
	Demand        []DemandSlot       `json:"demand"`
	Distances     map[string]float64 `json:"distances"`
	Zones         []string           `json:"zones"`
	ExcludedZones int                `json:"excludedZones"`
	Sources       []Source           `json:"sources"`
}

// streamTable holds only a row at a time, including the multi-GB feed file.
func streamTable(dir, name string, visit func(row) (bool, error)) (Source, error) {
	meta := Source{Name: name + ".csv"}
	f, err := os.Open(filepath.Join(dir, meta.Name))
	if err != nil {
		return meta, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return meta, err
	}
	meta.Bytes = info.Size()
	reader := csv.NewReader(f)
	header, err := reader.Read()
	if err != nil {
		return meta, err
	}
	header[0] = strings.TrimPrefix(header[0], "\ufeff")
	for {
		values, err := reader.Read()
		if err == io.EOF {
			return meta, nil
		}
		if err != nil {
			return meta, err
		}
		r := row{}
		for i, k := range header {
			r[k] = values[i]
		}
		meta.Sampled++
		stop, err := visit(r)
		if err != nil {
			return meta, fmt.Errorf("%s row %d: %w", name, meta.Sampled+1, err)
		}
		if stop {
			return meta, nil
		}
	}
}
func LoadShifts(dir string) ([]Shift, error) {
	shifts := []Shift{}
	var first time.Time
	_, err := streamTable(dir, "shifts", func(r row) (bool, error) {
		start, e := timestamp(r["shift_start"])
		if e != nil {
			return false, e
		}
		end, e := timestamp(r["shift_end"])
		if e != nil {
			return false, e
		}
		if first.IsZero() || start.Before(first) {
			first = start
		}
		duration := end.Sub(start)
		if duration >= time.Hour && duration <= 150*time.Minute && integer(r, "rides") >= 2 {
			shifts = append(shifts, Shift{r["shift_id"], r["driver_id"], r["shift_start"], r["shift_end"], integer(r, "rides"), number(r, "earnings")})
		}
		return false, nil
	})
	if err != nil {
		return nil, err
	}
	// A compact catalogue of early complete shifts keeps the first experiment fast.
	sort.Slice(shifts, func(i, j int) bool {
		if shifts[i].Start != shifts[j].Start {
			return shifts[i].Start < shifts[j].Start
		}
		return shifts[i].ID < shifts[j].ID
	})
	early := []Shift{}
	for _, s := range shifts {
		at, _ := timestamp(s.Start)
		if at.Sub(first) <= 5*time.Minute {
			early = append(early, s)
		}
	}
	if len(early) == 0 {
		return nil, fmt.Errorf("no complete 60–150 minute shifts in the opening five minutes")
	}
	sort.SliceStable(early, func(i, j int) bool { return early[i].Rides > early[j].Rides })
	if len(early) > 12 {
		early = early[:12]
	}
	return early, nil
}

func LoadExperiment(dir string, shift Shift) (*ExperimentScenario, error) {
	start, err := timestamp(shift.Start)
	if err != nil {
		return nil, err
	}
	end, err := timestamp(shift.End)
	if err != nil {
		return nil, err
	}
	d := &ExperimentScenario{Shift: shift, Duration: int(end.Sub(start).Seconds()), Radius: 15, Orders: []MarketOrder{}, Bids: []HistoricalBid{}, Snapshots: []HistorySnapshot{}, Demand: []DemandSlot{}, Distances: map[string]float64{}, Zones: []string{}, Sources: []Source{}}
	offset := func(value string) *int {
		at, e := timestamp(value)
		if e != nil {
			return nil
		}
		v := int(at.Sub(start).Seconds())
		return &v
	}
	var orderIndex = map[string]int{}
	load := func(name string, visit func(row) (bool, error)) error {
		meta, e := streamTable(dir, name, visit)
		d.Sources = append(d.Sources, meta)
		return e
	}
	if err := load("orders", func(r row) (bool, error) {
		at, e := timestamp(r["created_ts"])
		if e != nil {
			return false, e
		}
		if at.After(end) {
			return true, nil
		}
		if at.Before(start.Add(-30 * time.Minute)) {
			return false, nil
		}
		o := MarketOrder{ID: r["order_id"], At: int(at.Sub(start).Seconds()), From: r["from_zone"], To: r["to_zone"], Distance: number(r, "trip_distance_m") / 1000, Duration: integer(r, "trip_duration_s"), Price: number(r, "passenger_price"), CancelAt: offset(r["cancel_ts"])}
		orderIndex[o.ID] = len(d.Orders)
		d.Orders = append(d.Orders, o)
		return false, nil
	}); err != nil {
		return nil, err
	}
	if err := load("bids", func(r row) (bool, error) {
		at, e := timestamp(r["bid_ts"])
		if e != nil {
			return false, e
		}
		if at.After(end) {
			return true, nil
		}
		i, ok := orderIndex[r["order_id"]]
		if !ok {
			return false, nil
		}
		accept := offset(r["accept_ts"])
		if r["driver_id"] != shift.Driver && accept != nil {
			if d.Orders[i].CompetitorAt == nil || *accept < *d.Orders[i].CompetitorAt {
				d.Orders[i].CompetitorAt = accept
			}
		}
		if r["shift_id"] == shift.ID && r["driver_id"] == shift.Driver {
			d.Bids = append(d.Bids, HistoricalBid{r["order_id"], int(at.Sub(start).Seconds()), accept, offset(r["done_ts"]), number(r, "pickup_m") / 1000, integer(r, "pickup_s"), number(r, "bid_price"), r["outcome"], r["source"]})
		}
		return false, nil
	}); err != nil {
		return nil, err
	}
	if err := load("feed_snapshots", func(r row) (bool, error) {
		at, e := timestamp(r["ts"])
		if e != nil {
			return false, e
		}
		if at.After(end) {
			return true, nil
		}
		if r["shift_id"] != shift.ID || r["driver_id"] != shift.Driver {
			return false, nil
		}
		ids := []string{}
		if r["order_ids"] != "" {
			ids = strings.Split(r["order_ids"], ";")
		}
		t := int(at.Sub(start).Seconds())
		d.Snapshots = append(d.Snapshots, HistorySnapshot{t, r["driver_zone"], ids})
		if d.InitialZone == "" {
			d.InitialZone = r["driver_zone"]
			d.InitialZoneAt = t
			if radius := number(r, "radius_m"); radius > 0 {
				d.Radius = radius / 1000
			}
		}
		return false, nil
	}); err != nil {
		return nil, err
	}
	// Prefer the earliest observed zone, including a notification at shift start.
	if err := load("smart_notifications", func(r row) (bool, error) {
		at, e := timestamp(r["sent_ts"])
		if e != nil {
			return false, e
		}
		if at.After(end) {
			return true, nil
		}
		t := int(at.Sub(start).Seconds())
		if r["shift_id"] == shift.ID && r["driver_id"] == shift.Driver && (d.InitialZone == "" || t < d.InitialZoneAt) {
			d.InitialZone = r["driver_zone"]
			d.InitialZoneAt = t
		}
		return false, nil
	}); err != nil {
		return nil, err
	}
	if err := load("zone_distances", func(r row) (bool, error) {
		a, b := r["zone_a"], r["zone_b"]
		v, e := strconv.ParseFloat(r["distance_km"], 64)
		if e != nil {
			return false, e
		}
		d.Distances[a+":"+b] = v
		return false, nil
	}); err != nil {
		return nil, err
	}
	if err := load("zone_demand", func(r row) (bool, error) {
		at, e := timestamp(r["slot_start"])
		if e != nil {
			return false, e
		}
		if at.After(end) {
			return true, nil
		}
		if !at.Before(start.Add(-time.Hour)) {
			d.Demand = append(d.Demand, DemandSlot{r["zone"], int(at.Sub(start).Seconds()), integer(r, "orders"), integer(r, "drivers_in_feed")})
		}
		return false, nil
	}); err != nil {
		return nil, err
	}
	zones := map[string]bool{}
	for key := range d.Distances {
		a, _, _ := strings.Cut(key, ":")
		zones[a] = true
	}
	for z := range zones {
		d.Zones = append(d.Zones, z)
	}
	sort.Slice(d.Zones, func(i, j int) bool { a, _ := strconv.Atoi(d.Zones[i]); b, _ := strconv.Atoi(d.Zones[j]); return a < b })
	if !zones[d.InitialZone] {
		return nil, fmt.Errorf("initial zone %q has no distance matrix entry", d.InitialZone)
	}
	for _, o := range d.Orders {
		if !zones[o.From] || !zones[o.To] {
			d.ExcludedZones++
		}
	}
	sort.Slice(d.Orders, func(i, j int) bool { return d.Orders[i].At < d.Orders[j].At })
	if len(d.Orders) == 0 || len(d.Bids) == 0 {
		return nil, fmt.Errorf("shift has no market orders or historical bids")
	}
	return d, nil
}

// ExperimentAPI caches immutable scenarios. Every browser owns independent runs.
type ExperimentAPI struct {
	dir    string
	mu     sync.Mutex
	shifts []Shift
	cache  map[string][]byte
}

func NewExperimentAPI(dir string) *ExperimentAPI {
	return &ExperimentAPI{dir: dir, cache: map[string][]byte{}}
}
func (e *ExperimentAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	e.mu.Lock()
	defer e.mu.Unlock()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	fail := func(status int, err error) {
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
	}
	if e.shifts == nil {
		shifts, err := LoadShifts(e.dir)
		if err != nil {
			fail(503, fmt.Errorf("CSV смен недоступен: %w", err))
			return
		}
		e.shifts = shifts
	}
	if strings.HasSuffix(r.URL.Path, "/shifts") {
		json.NewEncoder(w).Encode(e.shifts)
		return
	}
	id := r.URL.Query().Get("shift_id")
	if id == "" {
		id = e.shifts[0].ID
	}
	if payload := e.cache[id]; payload != nil {
		w.Write(payload)
		return
	}
	var shift *Shift
	for i := range e.shifts {
		if e.shifts[i].ID == id {
			shift = &e.shifts[i]
			break
		}
	}
	if shift == nil {
		fail(404, errors.New("выберите смену из каталога"))
		return
	}
	scenario, err := LoadExperiment(e.dir, *shift)
	if err != nil {
		fail(503, err)
		return
	}
	payload, err := json.Marshal(scenario)
	if err != nil {
		fail(500, err)
		return
	}
	e.cache[id] = payload
	w.Write(payload)
}
