package drivee

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func sample(t *testing.T) Dataset {
	t.Helper()
	files := map[string]io.Reader{
		"orders":              strings.NewReader("order_id,from_zone,to_zone,trip_duration_s,trip_distance_m,passenger_price,recommended_price,status,final_price\n1,1,other,600,3000,400,420,done,9999\n2,2,3,1800,8000,150,150,cancel,\n"),
		"feed_snapshots":      strings.NewReader("shift_id,driver_id,ts,order_ids,pickup_m\n1,7,2026-01-01 10:00:10,2,4000\n1,7,2026-01-01 10:00:00,2;1,4000;200\n"),
		"smart_notifications": strings.NewReader("shift_id,driver_id,sent_ts,order_id,pickup_m,price\n1,7,2026-01-01 10:00:01,1,200,400\n"),
	}
	d, err := Import(files, "")
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestAcceptCommandSynonyms(t *testing.T) {
	for _, text := range []string{"бери", "возьми", "бери заказ", "возьми заказ", "Возьми!"} {
		t.Run(text, func(t *testing.T) {
			if got := parseCommand(text); got.Kind != "accept" {
				t.Fatalf("expected accept, got %+v", got)
			}
		})
	}
}

func TestShiftFlow(t *testing.T) {
	d := sample(t)
	start := time.Date(2026, 2, 1, 5, 0, 0, 0, time.UTC)
	s := newState(start)
	first := s.view(&d, start)
	if len(first.Notifications) != 0 || first.Feed[0].ID != 2 || s.recommendation(&d, first, start) != nil {
		t.Fatal(first)
	}
	s.Settings.Voice = true
	second := start.Add(time.Second)
	current := s.view(&d, second)
	if len(current.Notifications) != 1 || current.Feed[0].ID != 2 {
		t.Fatal(current)
	}
	u := s.recommendation(&d, current, second)
	if u == nil || u.OrderID != 1 || len(s.Log) != 0 {
		t.Fatal(u)
	}
	s.Settings.Smart = true
	if s.view(&d, second).Feed[0].ID != 1 {
		t.Fatal("ranking")
	}
	u.Played = &second
	s.record(&d, "assistant", *u, second)
	if s.recommendation(&d, current, second) != nil {
		t.Fatal("duplicate or unprofitable recommendation")
	}
	ended := start.Add(2300 * time.Millisecond)
	cmd := Command{ID: "a", Text: "Ставь четыреста!", Ended: ended}
	reply, err := s.apply(&d, cmd, parseCommand(cmd.Text), ended)
	if err != nil || reply.Bid != 400 || s.Decisions[1].Bid != 400 {
		t.Fatal(reply, err)
	}
	if _, err := s.apply(&d, cmd, parseCommand(cmd.Text), ended); err != nil || len(s.Log) != 2 {
		t.Fatal("retried command")
	}
	real := ended.Add(341 * time.Millisecond)
	s.record(&d, "assistant", *reply, real)
	var b bytes.Buffer
	if err := s.export(&b); err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(&b).ReadAll()
	if err != nil || len(rows) != 4 || rows[2][1] != "driver" || rows[2][4] != "400" || rows[3][6] != "2026-02-01 05:00:02.641" {
		t.Fatal(rows, err)
	}
	if s.view(&d, real).Earnings != nil {
		t.Fatal("bid counted as earnings")
	}
}

func TestExpiredTargetAndFilters(t *testing.T) {
	d := sample(t)
	now := time.Now()
	s := newState(now)
	s.Settings.Voice = true
	u := s.recommendation(&d, s.view(&d, now), now)
	s.record(&d, "assistant", *u, now)
	later := now.Add(11 * time.Second)
	cmd := Command{ID: "b", Text: "Бери", Ended: later}
	reply, err := s.apply(&d, cmd, parseCommand(cmd.Text), later)
	if err != nil || len(s.Decisions) != 0 || reply.Text != "Этот заказ уже недоступен." {
		t.Fatal(reply, err)
	}
	cmd = Command{ID: "c", Text: "Только от трёхсот рублей и не дальше трёх км", Ended: later}
	if _, err = s.apply(&d, cmd, parseCommand(cmd.Text), later); err != nil || s.Settings.MinPrice != 300 || s.Settings.MaxPickup != 3000 {
		t.Fatal(s.Settings, err)
	}
	d.HasOutcomes = true
	d.Rides = []Ride{{Done: d.Events[0].At.Add(time.Minute), Price: 400}}
	if *s.view(&d, later).Earnings != 0 || *s.view(&d, now.Add(time.Minute)).Earnings != 400 {
		t.Fatal("future earnings")
	}
}

func TestSpeechProvider(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test" {
			t.Error("missing auth")
		}
		switch r.URL.Path {
		case "/audio/transcriptions":
			f, _, err := r.FormFile("file")
			if err != nil {
				t.Error(err)
				return
			}
			defer f.Close()
			raw, _ := io.ReadAll(f)
			if string(raw) != "wav" || r.FormValue("language") != "ru" {
				t.Error("bad ASR request")
			}
			_, _ = io.WriteString(w, `{"text":"бери"}`)
		case "/audio/speech":
			var v map[string]string
			if err := json.NewDecoder(r.Body).Decode(&v); err != nil || v["response_format"] != "mp3" || v["input"] != "Беру" {
				t.Error(v, err)
			}
			_, _ = io.WriteString(w, "audio")
		default:
			t.Error(r.URL.Path)
		}
	}))
	defer server.Close()
	s := speechAPI{server.URL, "test", "asr", "tts", "voice", server.Client()}
	text, err := s.transcribe(context.Background(), strings.NewReader("wav"), "test.wav")
	if err != nil || text != "бери" {
		t.Fatal(text, err)
	}
	body, err := s.synthesize(context.Background(), "Беру")
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	raw, _ := io.ReadAll(body)
	if string(raw) != "audio" {
		t.Fatal("bad audio")
	}
}

func TestNotificationExpiresWithoutFeed(t *testing.T) {
	d := sample(t)
	d.Events = []Event{{At: d.Events[0].At, Smart: true, Listings: []Listing{{ID: 1, Pickup: 100}}}}
	start := time.Now()
	s := newState(start)
	if len(s.view(&d, start.Add(notificationLifetime-time.Millisecond)).Notifications) != 1 {
		t.Fatal("notification expired too early")
	}
	if len(s.view(&d, start.Add(notificationLifetime)).Notifications) != 0 {
		t.Fatal("expired notification remained visible")
	}
	s.Started = time.Time{}
	if len(s.view(&d, start).Notifications) != 0 {
		t.Fatal("events visible before start")
	}
}

func TestMalformedImport(t *testing.T) {
	_, err := Import(map[string]io.Reader{
		"orders":         strings.NewReader("order_id,from_zone,to_zone,trip_duration_s,trip_distance_m,passenger_price,recommended_price\n1,1,2,60,50,200,220\n"),
		"feed_snapshots": strings.NewReader("shift_id,driver_id,ts,order_ids,pickup_m\n1,7,2026-01-01 10:00:00,1;2,200\n"),
	}, "")
	if err == nil || !strings.Contains(err.Error(), "lengths differ") {
		t.Fatal(err)
	}
}
