package simulation

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func fixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	files := map[string]string{
		"orders":              "order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price\n100,2025-12-01 00:00:03,1,2,2500,300,250\n101,2025-12-01 00:00:15,2,1,3000,350,300\n102,2025-12-01 01:01:00,1,2,1000,120,150\n",
		"zone_distances":      "zone_a,zone_b,distance_km\n1,1,0\n1,2,5\n2,1,5\n2,2,0\n",
		"zone_demand":         "zone,slot_start,orders\n1,2025-12-01 00:00:00,8\n2,2025-12-01 00:30:00,12\n1,2025-12-02 00:00:00,1000\n",
		"shifts":              "driver_id\n7\n7\n",
		"feed_snapshots":      "driver_id,driver_zone\n7,2\n7,1\n",
		"bids":                "bid_price\n200\n300\n",
		"smart_notifications": "sent_ts,reaction_ts,status\n2025-12-01 00:00:00,2025-12-01 00:00:08,accept\n2025-12-01 00:00:10,2025-12-01 00:00:14,ignore\n",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(dir, name+".csv"), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}
func TestLoadBoundedWindowAndContext(t *testing.T) {
	d, err := Load(fixture(t))
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Orders) != 2 || d.Orders[0].At != 3 || d.Orders[0].Distance != 2.5 {
		t.Fatalf("wrong orders: %+v", d.Orders)
	}
	if len(d.Sources) != 7 || d.Distances["1:2"] != 5 {
		t.Fatal("missing sources or distances")
	}
	if len(d.Drivers) != 1 || d.Drivers[0].Zone != 2 {
		t.Fatalf("driver seed: %+v", d.Drivers)
	}
	if len(d.Zones) != 2 || d.Zones[0].Demand != 8 {
		t.Fatalf("demand escaped replay window: %+v", d.Zones)
	}
	if d.ReactionSeconds != 8 || d.HistoricalAcceptance != 50 || d.HistoricalBidPrice != 250 {
		t.Fatalf("bad historical metrics: %+v", d)
	}
}
func TestHandlerReportsMissingDataAndCanRetry(t *testing.T) {
	dir := fixture(t)
	file := filepath.Join(dir, "orders.csv")
	bytes, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	os.Remove(file)
	handler := NewHandler(dir)
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	w := httptest.NewRecorder()
	handler(w, req)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d", w.Code)
	}
	os.WriteFile(file, bytes, 0600)
	w = httptest.NewRecorder()
	handler(w, req)
	var d Dataset
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &d) != nil || len(d.Orders) != 2 {
		t.Fatal("handler did not recover")
	}
}
func TestScanStopsBeforeMalformedTail(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "sample.csv"), []byte("a,b\n1,2\n\"broken\n"), 0600)
	meta, err := scan(dir, "sample", 1, func(r row) error { return nil })
	if err != nil || meta.Sampled != 1 {
		t.Fatalf("scan exceeded bound: %+v %v", meta, err)
	}
}
