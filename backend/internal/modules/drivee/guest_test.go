package drivee

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

func TestGuestShiftReplay(t *testing.T) {
	tests := map[string]string{
		"orders": "order_id,from_zone,to_zone,trip_duration_s,trip_distance_m,passenger_price,recommended_price\n" +
			"101,1,2,600,3000,400,420\n102,1,3,1800,8000,150,150\n",
		"feed_snapshots": "shift_id,driver_id,ts,order_ids,pickup_m\n1,7,2025-12-01 10:00:00,101;102,200;4000\n",
		"smart_notifications": "shift_id,driver_id,sent_ts,order_id,pickup_m,price\n" +
			"1,7,2025-12-01 10:00:01,101,200,400\n",
	}
	replays := chi.NewRouter()
	GuestRoutes(replays)
	mux := http.NewServeMux()
	mux.Handle("/api/v1/drivee/replay/", http.StripPrefix("/api/v1", replays))
	const root = "/api/v1/drivee/replay/shifts/"
	var upload bytes.Buffer
	writer := multipart.NewWriter(&upload)
	for name, csv := range tests {
		f, err := writer.CreateFormFile(name, name+".csv")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(f, csv); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, root, &upload)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	created := httptest.NewRecorder()
	mux.ServeHTTP(created, req)
	if created.Code != http.StatusCreated {
		t.Fatal(created.Code, created.Body.String())
	}
	var shift struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &shift); err != nil {
		t.Fatal(err)
	}
	cookies := created.Result().Cookies()
	if shift.ID == "" || len(cookies) != 1 || cookies[0].Path != root+shift.ID || !cookies[0].HttpOnly {
		t.Fatal(shift, cookies)
	}
	request := func(method, path, body string, cookie *http.Cookie, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, root+shift.ID+path, strings.NewReader(body))
		if cookie != nil {
			req.AddCookie(cookie)
		}
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s %s: %d %s", method, path, res.Code, res.Body.String())
		}
		return res
	}

	request("GET", "/", "", nil, 404)
	request("GET", "/log.csv", "", nil, 404)
	request("PATCH", "/settings", `{"smart_feed_enabled":true,"voice_enabled":true}`, cookies[0], 200)
	request("POST", "/start", "", cookies[0], 200)
	next := request("POST", "/next", "", cookies[0], 200)
	var utterance struct {
		ID      string `json:"id"`
		OrderID int    `json:"order_id"`
	}
	if err := json.Unmarshal(next.Body.Bytes(), &utterance); err != nil {
		t.Fatal(err)
	}
	if utterance.ID == "" || utterance.OrderID != 101 {
		t.Fatal(next.Body.String())
	}
	played := `{"started_at":"` + time.Now().UTC().Format(time.RFC3339Nano) + `"}`
	request("POST", "/utterances/"+utterance.ID+"/played", played, cookies[0], 200)
	command := `{"command_id":"` + uuid.NewString() + `","text":"бери","ended_at":"` +
		time.Now().UTC().Format(time.RFC3339Nano) + `"}`
	request("POST", "/commands", command, cookies[0], 200)
	request("POST", "/finish", "", cookies[0], 200)
	log := request("GET", "/log.csv", "", cookies[0], 200)
	rows, err := csv.NewReader(log.Body).ReadAll()
	if err != nil || len(rows) != 3 || rows[1][1] != "assistant" || rows[1][2] != "101" ||
		rows[1][3] != "recommend" || rows[2][1] != "driver" || rows[2][2] != "101" {
		t.Fatalf("unexpected log: %v, %v", rows, err)
	}
}
