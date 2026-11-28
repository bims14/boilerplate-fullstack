package drivee

import (
	"encoding/json"
	"os"
	"testing"
)

func TestSharedOfferCases(t *testing.T) {
	raw, err := os.ReadFile("testdata/offer_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Price, Suggested, Duration, Pickup, MinPrice, MaxPickup, Rate, Bid int
		Fits                                                               bool
	}
	if err = json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		card := AssessOffer(Order{Price: c.Price, Suggested: c.Suggested, Duration: c.Duration}, c.Pickup, Settings{MinPrice: c.MinPrice, MaxPickup: c.MaxPickup})
		if card.Rate != c.Rate || card.Bid != c.Bid || card.Fits != c.Fits {
			t.Errorf("%+v: got %+v", c, card)
		}
	}
}
func TestSandboxRussianCommands(t *testing.T) {
	cases := map[string]CommandIntent{
		"Ставь четыреста!": {Kind: "bid", Price: 400},
		"Только от трёхсот рублей и не дальше трёх км": {Kind: "filter", Price: 300, Pickup: 3000},
		"Бери":           {Kind: "accept"},
		"Сбрось фильтры": {Kind: "reset"},
	}
	for text, want := range cases {
		if got := ParseCommand(text); got != want {
			t.Errorf("%q: %+v want %+v", text, got, want)
		}
	}
}
