package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSandboxDuplexRoutes(t *testing.T) {
	mux := newMux()
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/simulation/voice/offers", strings.NewReader(`{"order_id":"1-1003","price":250}`)))
	var lease struct {
		Token string `json:"token"`
	}
	decodeVoiceTest(t, w.Body.Bytes(), &lease)
	if w.Code != 201 || lease.Token == "" {
		t.Fatal(w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/simulation/voice/commands", strings.NewReader(`{"token":"`+lease.Token+`","request_id":"one","text":"Дима, бери"}`)))
	if w.Code != 200 || !strings.Contains(w.Body.String(), "ACCEPT") {
		t.Fatal(w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("DELETE", "/api/v1/simulation/voice/offers", strings.NewReader(`{"token":"`+lease.Token+`"}`)))
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/simulation/transcriptions", strings.NewReader("bad WAV")))
	if w.Code != 400 {
		t.Fatal("STT route missing", w.Code)
	}
}

func decodeVoiceTest(t *testing.T, data []byte, value any) {
	t.Helper()
	if err := json.Unmarshal(data, value); err != nil {
		t.Fatal(err)
	}
}
