package drivee

import (
	"fmt"
	"math"
)

// OfferPolicy supplies the shared evaluation constants and the map sandbox's
// fixed profitability threshold.
type OfferPolicy struct {
	PickupSpeedKmh      float64 `json:"pickupSpeedKmh"`
	MinimumSeconds      int     `json:"minimumSeconds"`
	MinimumRate         int     `json:"minimumRate"`
	MaxBidIncrease      float64 `json:"maxBidIncrease"`
	NotificationSeconds int     `json:"notificationSeconds"`
}

func DefaultOfferPolicy() OfferPolicy {
	return OfferPolicy{25, 60, 600, 0.15, int(notificationLifetime.Seconds())}
}

// AssessOffer contains jora's original offer heuristic, shared by the replay
// service. The sandbox receives its policy. Outcomes never enter the score.
func AssessOffer(order Order, pickup int, settings Settings) Card {
	policy := DefaultOfferPolicy()
	seconds := offerSeconds(order, pickup, policy)
	rate := int(float64(order.Price) * 3600 / seconds)
	bid := order.Price
	if order.Suggested > bid {
		bid = min(order.Suggested, int(math.Round(float64(order.Price)*(1+policy.MaxBidIncrease))))
	}
	fits := order.Price >= settings.MinPrice && (settings.MaxPickup == 0 || pickup <= settings.MaxPickup)
	return Card{order, pickup, bid, rate, fits, fmt.Sprintf("%d ₽/ч с учётом подачи", rate)}
}

func offerSeconds(order Order, pickup int, policy OfferPolicy) float64 {
	return math.Max(float64(policy.MinimumSeconds), float64(order.Duration)+float64(pickup)*3.6/policy.PickupSpeedKmh)
}

// CommandIntent exposes the deterministic Russian command parser to the local
// sandbox without requiring AI, a user account or a paid speech provider.
type CommandIntent struct {
	Kind   string `json:"kind"`
	Price  int    `json:"price"`
	Pickup int    `json:"pickup_m"`
}

func ParseCommand(text string) CommandIntent {
	in := parseCommand(text)
	return CommandIntent{in.Kind, in.Price, in.Pickup}
}
