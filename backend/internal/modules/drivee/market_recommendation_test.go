package drivee

import (
	"slices"
	"testing"
	"time"
)

func TestMarketCandidateUsesEachOrdersOwnMarket(t *testing.T) {
	order := func(id int64, zone string, price int) Card {
		return AssessOffer(Order{ID: id, From: zone, Duration: 600, Price: price}, 0, Settings{})
	}
	a := order(1, "busy", 150) // 900 ₽/ч
	b := order(2, "quiet", 80) // 480 ₽/ч
	candidates := []Card{a, b}
	observed := map[string][]observedOffer{
		"busy":  {{3, 600, 960}, {4, 600, 1000}, {5, 600, 1100}, {6, 600, 1200}, {7, 600, 1300}},
		"quiet": {{8, 600, 300}, {9, 600, 340}, {10, 600, 380}, {11, 600, 420}, {12, 600, 480}},
	}
	if got := marketCandidate(candidates, observed); got.ID != b.ID {
		t.Fatalf("want the order with a strong rate in its own zone, got %+v", got)
	}
	if got := marketCandidate([]Card{b}, observed); got.ID != b.ID {
		t.Fatalf("want the supported lone order, got %+v", got)
	}
	if got := marketCandidate([]Card{a}, observed); got.ID != 0 {
		t.Fatalf("do not recommend an order below its applicable market, got %+v", got)
	}
}

func TestColdStartRequiresVisibleAlternativesWithAClearLead(t *testing.T) {
	top := AssessOffer(Order{ID: 1, Duration: 600, Price: 90}, 0, Settings{})
	close := AssessOffer(Order{ID: 2, Duration: 600, Price: 85}, 0, Settings{})
	weak := AssessOffer(Order{ID: 3, Duration: 600, Price: 60}, 0, Settings{})

	if got := marketCandidate([]Card{top}, nil); got.ID != 0 {
		t.Fatal("one observation is not enough on cold start")
	}
	if got := marketCandidate([]Card{top, close}, nil); got.ID != 0 {
		t.Fatal("do not recommend merely because the card is first")
	}
	if got := marketCandidate([]Card{top, weak}, nil); got.ID != top.ID {
		t.Fatalf("recommend the clear leader, even below 600 ₽/ч: %+v", got)
	}
}

func TestRecentOffersExcludeFutureAndCountAnOrderOnce(t *testing.T) {
	at := time.Date(2025, 12, 18, 15, 0, 0, 0, time.UTC)
	d := Dataset{
		Orders: map[int64]Order{
			1: {ID: 1, From: "10", Duration: 600, Price: 80},
			2: {ID: 2, From: "10", Duration: 600, Price: 120},
			3: {ID: 3, From: "10", Duration: 600, Price: 120},
			4: {ID: 4, From: "10", Duration: 600, Price: 120},
		},
		Events: []Event{
			{At: at.Add(-time.Hour), Listings: []Listing{{ID: 4}}},
			{At: at.Add(-time.Minute), Listings: []Listing{{ID: 1}}},
			{At: at.Add(-time.Second), Smart: true, Listings: []Listing{{ID: 1, Price: 100}}},
			{At: at, Listings: []Listing{{ID: 2}}},
			{At: at.Add(time.Second), Listings: []Listing{{ID: 3}}},
		},
	}
	got := recentOffers(&d, at)["10"]
	if !slices.Equal(got, []observedOffer{{id: 1, seconds: 600, rate: 600}}) {
		t.Fatalf("expected only the latest valid past price for order 1, got %+v", got)
	}
}

func TestLiveAlternativesDeduplicateChannelsAndKeepFilters(t *testing.T) {
	s := newState(time.Time{})
	makeCard := func(id int64, price int) Card {
		return AssessOffer(Order{ID: id, Duration: 600, Price: price}, 0, Settings{MinPrice: 75})
	}
	s.Decisions[4] = Decision{OrderID: 4, Action: "skip"}
	v := View{
		Notifications: []Card{makeCard(1, 120)},
		Feed:          []Card{makeCard(1, 140), makeCard(2, 80), makeCard(3, 60), makeCard(4, 130)},
	}
	got := s.availableOffers(v)
	if len(got) != 2 || got[0].ID != 1 || got[0].Price != 120 || got[1].ID != 2 {
		t.Fatalf("unexpected current alternatives: %+v", got)
	}
}
