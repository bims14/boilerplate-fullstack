package simulation

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestSpeechCacheAndPrivateKey(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer test" {
			t.Error("missing provider auth")
		}
		io.WriteString(w, "ID3testaudio")
	}))
	defer upstream.Close()
	server := NewSpeechServer()
	server.base = upstream.URL
	server.key = "test"
	for i := 0; i < 2; i++ {
		w := httptest.NewRecorder()
		server.ServeHTTP(w, httptest.NewRequest("POST", "/speech", strings.NewReader(`{"text":"Заказ принят"}`)))
		if w.Code != 200 || w.Body.String() != "ID3testaudio" {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		if i == 1 && w.Header().Get("X-Speech-Cache") != "hit" {
			t.Fatal("cache miss")
		}
	}
	if calls.Load() != 1 {
		t.Fatal("billed duplicate synthesis", calls.Load())
	}
	meta := httptest.NewRecorder()
	server.ServeHTTP(meta, httptest.NewRequest("GET", "/speech", nil))
	if strings.Contains(meta.Body.String(), "test") {
		t.Fatal("key leaked in metadata")
	}
}
func TestSpeechInvalidInputAndProviderFailure(t *testing.T) {
	server := NewSpeechServer()
	server.key = ""
	w := httptest.NewRecorder()
	server.ServeHTTP(w, httptest.NewRequest("POST", "/", strings.NewReader(`{"text":"Привет"}`)))
	if w.Code != 503 {
		t.Fatal(w.Code)
	}
	w = httptest.NewRecorder()
	server.ServeHTTP(w, httptest.NewRequest("POST", "/", strings.NewReader(`{"text":""}`)))
	if w.Code != 400 {
		t.Fatal(w.Code)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(401) }))
	defer upstream.Close()
	server.base = upstream.URL
	server.key = "test"
	w = httptest.NewRecorder()
	server.ServeHTTP(w, httptest.NewRequest("POST", "/", strings.NewReader(`{"text":"Привет"}`)))
	if w.Code != 502 {
		t.Fatal(w.Code)
	}
}
