package drivee

import (
	"encoding/csv"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"time"
)

const shiftLayout = "2006-01-02 15:04:05"

type Order struct {
	ID        int64  `json:"order_id"`
	From      string `json:"from_zone"`
	To        string `json:"to_zone"`
	Duration  int    `json:"trip_duration_s"`
	Distance  int    `json:"trip_distance_m"`
	Price     int    `json:"passenger_price"`
	Suggested int    `json:"recommended_price"`
}

type Listing struct {
	ID     int64 `json:"order_id"`
	Pickup int   `json:"pickup_m"`
	Price  int   `json:"price,omitempty"`
}

type Event struct {
	At       time.Time
	Smart    bool
	Listings []Listing
}

type Ride struct {
	Done  time.Time
	Price int
}

type Dataset struct {
	Shift       string
	Driver      string
	Orders      map[int64]Order
	Events      []Event
	Rides       []Ride
	HasOutcomes bool
}

type row map[string]string

func (r row) number(k string) (int, error) {
	n, e := strconv.Atoi(r[k])
	if e != nil || n < 0 || n > 2147483647 {
		return 0, fmt.Errorf("invalid %s", k)
	}
	return n, nil
}

func idValue(s string) (int64, error) {
	id, e := strconv.ParseInt(s, 10, 64)
	if e != nil || id <= 0 {
		return 0, fmt.Errorf("invalid order_id")
	}
	return id, nil
}

func (r row) instant(k string) (time.Time, error) {
	return time.Parse(shiftLayout, r[k])
}

func readTable(name string, src io.Reader, fields string, consume func(row) error) error {
	if src == nil {
		return fmt.Errorf("missing %s.csv", name)
	}
	reader := csv.NewReader(src)
	hdr, err := reader.Read()
	if err != nil {
		return fmt.Errorf("%s: missing header", name)
	}
	hdr[0] = strings.TrimPrefix(hdr[0], "\ufeff")
	columns := map[string]bool{}
	for _, key := range hdr {
		if columns[key] {
			return fmt.Errorf("%s: duplicate column %s", name, key)
		}
		columns[key] = true
	}
	for _, key := range strings.Fields(fields) {
		if !columns[key] {
			return fmt.Errorf("%s: missing column %s", name, key)
		}
	}
	for line := 2; ; line++ {
		values, err := reader.Read()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return fmt.Errorf("%s row %d: %w", name, line, err)
		}
		r := row{}
		for i, key := range hdr {
			r[key] = strings.TrimSpace(values[i])
		}
		if err := consume(r); err != nil {
			return fmt.Errorf("%s row %d: %w", name, line, err)
		}
	}
}

// Import selects one shift. Historical outcome columns in orders and notifications
// are deliberately ignored. Only completed historical rides enter the earnings view.
func Import(files map[string]io.Reader, selected string) (Dataset, error) {
	d := Dataset{Shift: selected, Orders: map[int64]Order{}}
	err := readTable("orders", files["orders"], "order_id from_zone to_zone trip_duration_s trip_distance_m passenger_price recommended_price", func(r row) error {
		id, e := idValue(r["order_id"])
		if e != nil {
			return e
		}
		if _, ok := d.Orders[id]; ok {
			return fmt.Errorf("duplicate order %d", id)
		}
		o := Order{ID: id, From: r["from_zone"], To: r["to_zone"]}
		for key, out := range map[string]*int{"trip_duration_s": &o.Duration, "trip_distance_m": &o.Distance, "passenger_price": &o.Price, "recommended_price": &o.Suggested} {
			if r[key] == "" && key == "recommended_price" {
				continue
			}
			*out, e = r.number(key)
			if e != nil {
				return e
			}
		}
		d.Orders[id] = o
		return nil
	})
	if err != nil {
		return d, err
	}
	selectRow := func(r row) (bool, error) {
		if r["shift_id"] == "" || r["driver_id"] == "" {
			return false, fmt.Errorf("missing shift_id or driver_id")
		}
		if selected != "" && r["shift_id"] != selected {
			return false, nil
		}
		if d.Shift == "" {
			d.Shift = r["shift_id"]
		}
		if d.Shift != r["shift_id"] {
			return false, fmt.Errorf("multiple shifts: specify shift_id")
		}
		if d.Driver == "" {
			d.Driver = r["driver_id"]
		}
		if d.Driver != r["driver_id"] {
			return false, fmt.Errorf("inconsistent driver_id")
		}
		return true, nil
	}
	for _, name := range []string{"feed_snapshots", "smart_notifications"} {
		smart := name == "smart_notifications"
		fields := "shift_id driver_id ts order_ids pickup_m"
		if smart {
			fields = "shift_id driver_id sent_ts order_id pickup_m price"
		}
		err = readTable(name, files[name], fields, func(r row) error {
			keep, e := selectRow(r)
			if e != nil || !keep {
				return e
			}
			key, ids := "ts", r["order_ids"]
			if smart {
				key, ids = "sent_ts", r["order_id"]
			}
			at, e := r.instant(key)
			if e != nil {
				return e
			}
			ev := Event{At: at, Smart: smart}
			if ids != "" || r["pickup_m"] != "" || smart {
				orders, pickups := strings.Split(ids, ";"), strings.Split(r["pickup_m"], ";")
				if len(orders) != len(pickups) {
					return fmt.Errorf("order_ids and pickup_m lengths differ")
				}
				for i, v := range orders {
					id, e := idValue(strings.TrimSpace(v))
					if e != nil {
						return e
					}
					if _, ok := d.Orders[id]; !ok {
						return fmt.Errorf("unknown order %d", id)
					}
					m, e := (row{"pickup_m": strings.TrimSpace(pickups[i])}).number("pickup_m")
					if e != nil {
						return e
					}
					item := Listing{ID: id, Pickup: m}
					if smart {
						item.Price, e = r.number("price")
						if e != nil {
							return e
						}
					}
					ev.Listings = append(ev.Listings, item)
				}
			}
			d.Events = append(d.Events, ev)
			return nil
		})
		if err != nil {
			return d, err
		}
	}
	// Keep only orders visible in this shift in the persistent replay session.
	visible := make(map[int64]Order)
	for _, event := range d.Events {
		for _, listing := range event.Listings {
			visible[listing.ID] = d.Orders[listing.ID]
		}
	}
	d.Orders = visible
	if len(d.Events) == 0 {
		return d, fmt.Errorf("no events for shift")
	}
	sort.SliceStable(d.Events, func(i, j int) bool {
		return d.Events[i].At.Before(d.Events[j].At)
	})
	if bids := files["bids"]; bids != nil {
		d.HasOutcomes = true
		err = readTable("bids", bids, "shift_id driver_id outcome done_ts bid_price", func(r row) error {
			if r["shift_id"] != d.Shift || r["driver_id"] != d.Driver || r["outcome"] != "done" {
				return nil
			}
			t, e := r.instant("done_ts")
			if e != nil {
				return e
			}
			p, e := r.number("bid_price")
			if e != nil {
				return e
			}
			d.Rides = append(d.Rides, Ride{t, p})
			return nil
		})
	}
	return d, err
}
