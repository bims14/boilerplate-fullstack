package simulation

import (
	"encoding/binary"
	"encoding/json"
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

func TestSpeechModelSelection(t *testing.T) {
	var requests []map[string]string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		requests = append(requests, body)
		_, _ = w.Write([]byte{1, 2, 3, 4})
	}))
	defer upstream.Close()
	server := NewSpeechServer()
	server.base, server.key = upstream.URL, "test"
	cases := []struct{ model, voice, format, mime string }{
		{"google/gemini-3.1-flash-tts-preview", "Kore", "pcm", "audio/wav"},
		{"microsoft/mai-voice-2.1-flash", "ru-RU-Lev:MAI-Voice-2.1-Flash", "mp3", "audio/mpeg"},
		{"x-ai/grok-voice-tts-1.0", "eve", "mp3", "audio/mpeg"},
	}
	for _, tc := range cases {
		for i := 0; i < 2; i++ {
			w := httptest.NewRecorder()
			server.ServeHTTP(w, httptest.NewRequest("POST", "/speech", strings.NewReader(`{"text":"Привет","model":"`+tc.model+`"}`)))
			if w.Code != 200 || w.Header().Get("Content-Type") != tc.mime {
				t.Fatalf("%s: %d %s", tc.model, w.Code, w.Body.String())
			}
			if i == 1 && w.Header().Get("X-Speech-Cache") != "hit" {
				t.Fatal("cache miss")
			}
			if tc.format == "pcm" {
				audio := w.Body.Bytes()
				if len(audio) != 48 || string(audio[:4]) != "RIFF" || binary.LittleEndian.Uint32(audio[24:]) != 24000 || binary.LittleEndian.Uint32(audio[40:]) != 4 {
					t.Fatal("invalid WAV")
				}
			}
		}
		body := requests[len(requests)-1]
		if body["model"] != tc.model || body["voice"] != tc.voice || body["response_format"] != tc.format {
			t.Fatal(body)
		}
	}
	if len(requests) != 3 {
		t.Fatal("models shared cached audio", len(requests))
	}
	w := httptest.NewRecorder()
	server.ServeHTTP(w, httptest.NewRequest("POST", "/speech", strings.NewReader(`{"text":"Привет","model":"unknown"}`)))
	if w.Code != 400 || len(requests) != 3 {
		t.Fatal("unknown model accepted")
	}
}
