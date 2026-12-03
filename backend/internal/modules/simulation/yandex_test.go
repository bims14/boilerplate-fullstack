package simulation

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestYandexClientEventPolicy(t *testing.T) {
	cleanCancel, ok := yandexClientEvent([]byte(`{"type":"response.cancel","event_id":"cancel1","response_id":"response1"}`))
	if !ok || !strings.Contains(string(cleanCancel), `"event_id":"cancel1"`) || !strings.Contains(string(cleanCancel), `"response_id":"response1"`) {
		t.Fatalf("lost cancellation correlation: %s", cleanCancel)
	}
	for _, data := range []string{
		`{"type":"session.update","session":{"tools":[{"name":"unsafe"}]}}`,
		`{"type":"input_audio_buffer.append","audio":"AAAAA"}`,
		`{"type":"input_audio_buffer.append","audio":"AA=="}`,
		`{"type":"app.tool_result","call_id":"a","output":"not json"}`,
		`{"type":"app.announcement","text":"Заказ принят"}`,
		`{"type":"unknown"}`, `null`,
	} {
		if _, ok := yandexClientEvent([]byte(data)); ok {
			t.Fatalf("accepted %s", data)
		}
	}
	for _, data := range []string{
		`{"type":"input_audio_buffer.append","audio":"AAA="}`,
		`{"type":"response.cancel","session":{"api_key":"ignored"}}`,
		`{"type":"app.context","text":"{\"orders\":[]}"}`,

		`{"type":"app.tool_result","call_id":"call1","output":"{\"ok\":false}"}`,
	} {
		clean, ok := yandexClientEvent([]byte(data))
		if !ok || !json.Valid(clean) || strings.Contains(string(clean), "api_key") {
			t.Fatalf("bad transformed event %s", clean)
		}
	}
}

func TestYandexContextDoesNotReplaceSavedPrompt(t *testing.T) {
	clean, ok := yandexClientEvent([]byte(`{"type":"app.context","text":"{\"orders\":[]}"}`))
	if !ok {
		t.Fatal("context rejected")
	}
	var event map[string]any
	_ = json.Unmarshal(clean, &event)
	if event["type"] != "conversation.item.create" {
		t.Fatal("context overwrites saved prompt")
	}
	s := &YandexRealtime{prompt: "saved", voice: "denis", role: "casual"}
	config := s.session()["session"].(map[string]any)
	if _, ok := config["instructions"]; ok {
		t.Fatal("saved prompt overridden at handshake")
	}
}

func TestYandexConfigTicketAndOrigin(t *testing.T) {
	t.Setenv("YANDEX_CLOUD_API_KEY", "private-test-key")
	t.Setenv("YANDEX_CLOUD_FOLDER_ID", "test-folder")
	t.Setenv("YANDEX_PROMPT_ID", "test-prompt")
	s := NewYandexRealtime()
	status := httptest.NewRecorder()
	s.Status(status, httptest.NewRequest("GET", "/", nil))
	if strings.Contains(status.Body.String(), s.key) || !strings.Contains(status.Body.String(), `"configured":true`) {
		t.Fatal(status.Body.String())
	}
	ticket := httptest.NewRecorder()
	s.Ticket(ticket, httptest.NewRequest("POST", "/", nil))
	var body struct {
		Ticket string `json:"ticket"`
	}
	_ = json.Unmarshal(ticket.Body.Bytes(), &body)
	if ticket.Code != 201 || body.Ticket == "" || !s.consumeTicket(body.Ticket) || s.consumeTicket(body.Ticket) {
		t.Fatal("ticket must be single-use")
	}
	s.tickets["expired"] = time.Now().Add(-time.Second)
	if s.consumeTicket("expired") {
		t.Fatal("expired ticket accepted")
	}
	for _, tc := range []struct {
		origin  string
		allowed bool
	}{{"http://localhost:15173", true}, {"http://localhost:15174", false}, {"https://evil.example", false}, {"null", false}, {"", false}} {
		req := httptest.NewRequest("GET", "http://localhost:15173/api/v1/simulation/yandex/realtime", nil)
		req.Header.Set("Origin", tc.origin)
		if s.allowedOrigin(req) != tc.allowed {
			t.Fatalf("origin %q", tc.origin)
		}
	}
	encoded, _ := json.Marshal(s.session())
	if !strings.Contains(string(encoded), "test-prompt") || !strings.Contains(string(encoded), "ru-RU") || strings.Contains(string(encoded), s.key) {
		t.Fatal(string(encoded))
	}
}

func TestYandexRelayUsesPrivateKeyAndRedactsProviderConfiguration(t *testing.T) {
	t.Setenv("YANDEX_CLOUD_API_KEY", "private-test-key")
	t.Setenv("YANDEX_CLOUD_FOLDER_ID", "test-folder")
	s := NewYandexRealtime()
	upstreamEvents := make(chan map[string]any, 4)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Api-Key private-test-key" || r.URL.Query().Get("model") != "gpt://test-folder/speech-realtime-max-tts-live/latest" {
			t.Error("missing private provider credentials or model")
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		ctx := r.Context()
		for i := 0; i < 2; i++ {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var event map[string]any
			_ = json.Unmarshal(data, &event)
			upstreamEvents <- event
			if i == 0 {
				_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"session.updated","session":{"instructions":"private-provider-data"}}`))
			} else {
				_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"response.output_audio.delta","response_id":"r1","delta":"AAA="}`))
			}
		}
		_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"error","error":{"code":"invalid_credentials","message":"private-test-key is invalid"}}`))
		_, _, _ = conn.Read(ctx)
	}))
	defer provider.Close()
	s.endpoint = "ws" + strings.TrimPrefix(provider.URL, "http")
	server := httptest.NewServer(s)
	defer server.Close()
	s.mu.Lock()
	s.tickets["one-use"] = time.Now().Add(time.Minute)
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"?ticket=one-use", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{server.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	_, data, err := conn.Read(ctx)
	if err != nil || strings.Contains(string(data), "private-provider-data") || !strings.Contains(string(data), "session.updated") {
		t.Fatalf("unexpected provider event %s (%v)", data, err)
	}
	if err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"input_audio_buffer.append","audio":"AAA="}`)); err != nil {
		t.Fatal(err)
	}
	_, data, err = conn.Read(ctx)
	if err != nil || !strings.Contains(string(data), "response.output_audio.delta") {
		t.Fatalf("audio not relayed: %s (%v)", data, err)
	}
	_, data, err = conn.Read(ctx)
	if err != nil || strings.Contains(string(data), "private-test-key") || !strings.Contains(string(data), "invalid_credentials") {
		t.Fatalf("unsafe provider error: %s (%v)", data, err)
	}
	initial := <-upstreamEvents
	if initial["type"] != "session.update" {
		t.Fatal(initial)
	}
	audio := <-upstreamEvents
	if audio["type"] != "input_audio_buffer.append" {
		t.Fatal(audio)
	}
}
