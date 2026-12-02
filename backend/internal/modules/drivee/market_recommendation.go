package drivee

import (
	"slices"
	"sort"
	"time"
)

const (
	recommendationLookback = 20 * time.Minute
	minComparableOffers    = 5
	coldStartLead          = 1.15
)

// availableOffers compares the currently visible offers. Notification terms
// take precedence, as they do when a command resolves an order through View.find.
func (s *State) availableOffers(v View) []Card {
	candidates := make([]Card, 0, len(v.Notifications)+len(v.Feed))
	seen := map[int64]bool{}
	for _, cards := range [][]Card{v.Notifications, v.Feed} {
		for _, card := range cards {
			if seen[card.ID] {
				continue
			}
			seen[card.ID] = true
			if _, decided := s.Decisions[card.ID]; decided || !card.Fits || card.Duration <= 0 || card.Rate <= 0 {
				continue
			}
			candidates = append(candidates, card)
		}
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].Rate != candidates[j].Rate {
			return candidates[i].Rate > candidates[j].Rate
		}
		return candidates[i].Pickup < candidates[j].Pickup
	})
	return candidates
}

type observedOffer struct {
	id      int64
	seconds float64
	rate    int
}

// recentOffers uses one observation per order, taken from the most
// recent past snapshot or notification. Completed rides and future events
// are intentionally absent from this comparison.
func recentOffers(d *Dataset, at time.Time) map[string][]observedOffer {
	policy := DefaultOfferPolicy()
	end := sort.Search(len(d.Events), func(i int) bool { return !d.Events[i].At.Before(at) })
	earliest := at.Add(-recommendationLookback)
	seen := map[int64]bool{}
	offers := map[string][]observedOffer{}
	for i := end - 1; i >= 0 && !d.Events[i].At.Before(earliest); i-- {
		for _, listing := range d.Events[i].Listings {
			if seen[listing.ID] {
				continue
			}
			seen[listing.ID] = true
			order, ok := d.Orders[listing.ID]
			if !ok || order.From == "" || order.Duration <= 0 {
				continue
			}
			seconds := offerSeconds(order, listing.Pickup, policy)
			if listing.Price > 0 {
				order.Price = listing.Price
			}
			rate := int(float64(order.Price) * 3600 / seconds)
			if rate > 0 {
				offers[order.From] = append(offers[order.From], observedOffer{listing.ID, seconds, rate})
			}
		}
	}
	return offers
}

func marketCandidate(candidates []Card, observed map[string][]observedOffer) Card {
	policy := DefaultOfferPolicy()
	for i, card := range candidates {
		cycle := offerSeconds(card.Order, card.Pickup, policy)
		var rates []int
		for _, offer := range observed[card.From] {
			if offer.id != card.ID && offer.seconds >= cycle/2 && offer.seconds <= cycle*2 {
				rates = append(rates, offer.rate)
			}
		}
		if len(rates) >= minComparableOffers {
			slices.Sort(rates)
			// The nearest-rank 75th percentile is a market-relative threshold.
			if card.Rate >= rates[(3*len(rates)+3)/4-1] {
				return card
			}
			continue
		}
		if i == 0 && leadsLiveAlternatives(card, candidates[1:]) {
			return card
		}
	}
	return Card{}
}

func leadsLiveAlternatives(candidate Card, alternatives []Card) bool {
	n := len(alternatives)
	if n == 0 {
		return false
	}
	// In the first snapshots a clear lead over the visible alternatives can
	// justify advice. A lone order requires enough historical comparables.
	median := (float64(alternatives[(n-1)/2].Rate) + float64(alternatives[n/2].Rate)) / 2
	return float64(candidate.Rate) >= coldStartLead*median
}
