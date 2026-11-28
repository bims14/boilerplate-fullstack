package drivee

import (
	"encoding/csv"
	"fmt"
	"io"
	"math"
	"sort"
	"strconv"
	"time"
)

const notificationLifetime = 8 * time.Second

type Settings struct {
	Smart     bool `json:"smart_feed_enabled"`
	Voice     bool `json:"voice_enabled"`
	MinPrice  int  `json:"min_price"`
	MaxPickup int  `json:"max_pickup_m"`
}

type Card struct {
	Order
	Pickup int    `json:"pickup_m"`
	Bid    int    `json:"suggested_bid"`
	Rate   int    `json:"rub_per_hour"`
	Fits   bool   `json:"matches_filters"`
	Reason string `json:"reason"`
}

type Utterance struct {
	ID      string     `json:"id"`
	Text    string     `json:"text"`
	Action  string     `json:"action"`
	OrderID int64      `json:"order_id,omitempty"`
	Bid     int        `json:"bid,omitempty"`
	Issued  time.Time  `json:"issued_at"`
	Played  *time.Time `json:"played_at,omitempty"`
}

type LogEntry struct {
	At      time.Time
	Real    time.Time
	Speaker string
	Utterance
}

type Decision struct {
	Action  string `json:"action"`
	OrderID int64  `json:"order_id"`
	Bid     int    `json:"bid,omitempty"`
}

type State struct {
	Started   time.Time
	Finished  *time.Time
	Settings  Settings
	Decisions map[int64]Decision
	Speech    map[string]*Utterance
	Log       []LogEntry
}

func newState(now time.Time) State {
	return State{Started: now, Decisions: map[int64]Decision{}, Speech: map[string]*Utterance{}}
}

func (s *State) clock(d *Dataset, now time.Time) time.Time {
	if s.Finished != nil && now.After(*s.Finished) {
		now = *s.Finished
	}
	if s.Started.IsZero() {
		return d.Events[0].At
	}
	elapsed := now.Sub(s.Started)
	if elapsed < 0 {
		elapsed = 0
	}
	return d.Events[0].At.Add(elapsed)
}

type View struct {
	Shift         string             `json:"shift_id"`
	At            string             `json:"ts"`
	Started       bool               `json:"started"`
	Finished      bool               `json:"finished"`
	Settings      Settings           `json:"settings"`
	Feed          []Card             `json:"feed"`
	Notifications []Card             `json:"notifications"`
	Decisions     map[int64]Decision `json:"decisions"`
	Earnings      *int               `json:"earnings,omitempty"`
}

func (s *State) card(d *Dataset, item Listing) Card {
	o := d.Orders[item.ID]
	if item.Price > 0 {
		o.Price = item.Price
	}
	// Estimate pickup at 25 km/h. A one-minute floor limits outlier trips.
	seconds := math.Max(60, float64(o.Duration) + float64(item.Pickup) * 3.6 / 25)
	rate := int(float64(o.Price) * 3600 / seconds)
	bid := o.Price
	if o.Suggested > bid {
		bid = min(o.Suggested, int(math.Round(float64(o.Price) * 1.15)))
	}
	fits := o.Price >= s.Settings.MinPrice && (s.Settings.MaxPickup == 0 || item.Pickup <= s.Settings.MaxPickup)
	return Card{o, item.Pickup, bid, rate, fits, fmt.Sprintf("%d ₽/ч с учётом подачи", rate)}
}

func (s *State) view(d *Dataset, now time.Time) View {
	at := s.clock(d, now)
	v := View{Shift: d.Shift, At: at.Format(shiftLayout), Started: !s.Started.IsZero(), Finished: s.Finished != nil, Settings: s.Settings, Feed: []Card{}, Notifications: []Card{}, Decisions: s.Decisions}
	if !v.Started {
		return v
	}
	end := sort.Search(len(d.Events), func(i int) bool {
		return d.Events[i].At.After(at)
	})
	foundFeed := false
	notifications := map[int64]bool{}
	for i := end - 1; i >= 0; i-- {
		ev := d.Events[i]
		expired := at.Sub(ev.At) >= notificationLifetime
		if foundFeed && expired {
			break
		}
		if ev.Smart {
			if !expired {
				for _, l := range ev.Listings {
					if !notifications[l.ID] {
						v.Notifications = append(v.Notifications, s.card(d, l))
						notifications[l.ID] = true
					}
				}
			}
		} else if !foundFeed {
			for _, l := range ev.Listings {
				v.Feed = append(v.Feed, s.card(d, l))
			}
			foundFeed = true
		}
	}
	if s.Settings.Smart {
		sort.SliceStable(v.Feed, func(i, j int) bool {
			if v.Feed[i].Fits != v.Feed[j].Fits {
				return v.Feed[i].Fits
			}
			return v.Feed[i].Rate > v.Feed[j].Rate
		})
	}
	if d.HasOutcomes {
		earnings := 0
		for _, trip := range d.Rides {
			if !trip.Done.After(at) {
				earnings += trip.Price
			}
		}
		v.Earnings = &earnings
	}
	return v
}

func (v View) find(id int64) (Card, bool) {
	for _, cards := range [][]Card{v.Notifications, v.Feed} {
		for _, c := range cards {
			if c.ID == id {
				return c, true
			}
		}
	}
	return Card{}, false
}

func (s *State) recommendation(v View, now time.Time) *Utterance {
	if !v.Started || !s.Settings.Voice || v.Finished {
		return nil
	}
	heard := make(map[int64]bool)
	for _, entry := range s.Log {
		if entry.Speaker == "assistant" && entry.Action == "recommend" {
			heard[entry.OrderID] = true
		}
	}
	var best Card
	for _, cards := range [][]Card{v.Notifications, v.Feed} {
		for _, c := range cards {
			if _, ok := s.Decisions[c.ID]; ok {
				continue
			}
			if heard[c.ID] {
				continue
			}
			if c.Fits && c.Rate >= 600 && c.Rate > best.Rate {
				best = c
			}
		}
	}
	if best.ID == 0 {
		return nil
	}
	id := fmt.Sprintf("order-%d-%d-%d", best.ID, best.Bid, best.Pickup)
	if issued := s.Speech[id]; issued != nil {
		return issued
	}
	u := &Utterance{
		ID: id, Issued: now, Action: "recommend", OrderID: best.ID, Bid: best.Bid,
		Text: fmt.Sprintf("Подача %d метров. Советую ставку %d рублей.", best.Pickup, best.Bid),
	}
	s.Speech[id] = u
	return u
}

func (s *State) focus(real time.Time) int64 {
	var last time.Time
	var order int64
	for _, l := range s.Log {
		if l.Speaker == "assistant" && l.Action == "recommend" && !l.Real.After(real) && !l.Real.Before(last) {
			last, order = l.Real, l.OrderID
		}
	}
	return order
}

func (s *State) record(d *Dataset, who string, u Utterance, real time.Time) {
	s.Log = append(s.Log, LogEntry{s.clock(d, real), real, who, u})
}

func (s *State) export(w io.Writer) error {
	rows := append([]LogEntry(nil), s.Log...)
	sort.SliceStable(rows, func(i, j int) bool {
		return rows[i].Real.Before(rows[j].Real)
	})
	out := csv.NewWriter(w)
	if err := out.Write([]string{"ts", "speaker", "order_id", "action", "bid", "text", "real_ts"}); err != nil {
		return err
	}
	for _, row := range rows {
		var id, bid string
		if row.OrderID != 0 {
			id = strconv.FormatInt(row.OrderID, 10)
		}
		if row.Bid != 0 {
			bid = strconv.Itoa(row.Bid)
		}
		if err := out.Write([]string{row.At.Format(shiftLayout), row.Speaker, id, row.Action, bid, row.Text, row.Real.UTC().Format("2006-01-02 15:04:05.000")}); err != nil {
			return err
		}
	}
	out.Flush()
	return out.Error()
}
