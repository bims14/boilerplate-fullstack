package simulation

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func experimentFixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	files := map[string]string{
		"shifts":              "shift_id,driver_id,shift_start,shift_end,rides,earnings\n42,7,2025-12-01 00:00:00,2025-12-01 01:00:00,2,500\n",
		"orders":              "order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,cancel_ts\n1,2025-12-01 00:00:01,1,2,2000,60,250,\n2,2025-12-01 00:00:02,other,1,1000,60,250,\n3,2025-12-01 00:00:03,2,1,1000,60,250,\n4,2025-12-01 02:00:00,1,2,1000,60,250,\n",
		"bids":                "order_id,driver_id,shift_id,bid_ts,bid_price,pickup_m,pickup_s,outcome,accept_ts,done_ts\n1,7,42,2025-12-01 00:00:05,250,300,30,done,2025-12-01 00:00:10,2025-12-01 00:01:40\n3,8,43,2025-12-01 00:00:06,250,400,40,done,2025-12-01 00:00:12,2025-12-01 00:01:52\n",
		"feed_snapshots":      "shift_id,driver_id,ts,driver_zone,radius_m,order_ids,pickup_m\n42,7,2025-12-01 00:00:02,1,15000,1,300\n42,7,2025-12-01 02:00:00,2,15000,,\n",
		"smart_notifications": "shift_id,driver_id,sent_ts,driver_zone\n42,7,2025-12-01 00:00:01,1\n",
		"zone_distances":      "zone_a,zone_b,distance_km\n1,1,0\n1,2,2\n2,1,2\n2,2,0\n",
		"zone_demand":         "zone,slot_start,orders,drivers_in_feed\n1,2025-12-01 00:00:00,10,2\n2,2025-12-01 00:00:00,20,3\n",
	}
	for name, data := range files {
		if err := os.WriteFile(filepath.Join(dir, name+".csv"), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}
func TestExperimentLoadsCompleteShiftAndMarket(t *testing.T) {
	dir := experimentFixture(t)
	shifts, err := LoadShifts(dir)
	if err != nil {
		t.Fatal(err)
	}
	d, err := LoadExperiment(dir, shifts[0])
	if err != nil {
		t.Fatal(err)
	}
	if d.Duration != 3600 || len(d.Orders) != 3 || len(d.Bids) != 1 || len(d.Snapshots) != 1 {
		t.Fatalf("incomplete scenario: %+v", d)
	}
	if d.Orders[1].From != "other" || d.ExcludedZones != 1 {
		t.Fatal("unknown zone silently coerced")
	}
	if d.Orders[0].CompetitorAt != nil {
		t.Fatal("target driver's historical acceptance blocked own alternatives")
	}
	if d.Orders[2].CompetitorAt == nil || *d.Orders[2].CompetitorAt != 12 {
		t.Fatal("missing background competitor")
	}
	if d.Bids[0].DoneAt == nil || *d.Bids[0].DoneAt != 100 {
		t.Fatal("missing observed completion")
	}
	if d.InitialZone != "1" || d.InitialZoneAt != 1 {
		t.Fatal("initial observation not reconstructed")
	}
}
func TestExperimentAPIAndRetry(t *testing.T) {
	dir := experimentFixture(t)
	api := NewExperimentAPI(dir)
	for _, path := range []string{"/api/v1/simulation/experiments/shifts", "/api/v1/simulation/experiments/scenario?shift_id=42"} {
		w := httptest.NewRecorder()
		api.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 200 || !json.Valid(w.Body.Bytes()) {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
	}
	w := httptest.NewRecorder()
	api.ServeHTTP(w, httptest.NewRequest("GET", "/scenario?shift_id=unknown", nil))
	if w.Code != 404 {
		t.Fatal(w.Code)
	}
	api = NewExperimentAPI(dir)
	file := filepath.Join(dir, "orders.csv")
	raw, _ := os.ReadFile(file)
	os.Remove(file)
	w = httptest.NewRecorder()
	api.ServeHTTP(w, httptest.NewRequest("GET", "/scenario", nil))
	if w.Code != 503 {
		t.Fatal(w.Code)
	}
	os.WriteFile(file, raw, 0600)
	w = httptest.NewRecorder()
	api.ServeHTTP(w, httptest.NewRequest("GET", "/scenario", nil))
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if strings.Contains(w.Body.String(), "NaN") {
		t.Fatal("invalid numeric output")
	}
}
