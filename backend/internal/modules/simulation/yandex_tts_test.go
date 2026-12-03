package simulation

import (
	"context"
	"encoding/json"
	"github.com/coder/websocket"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestYandexSavedAgentSpeechUsesPrivateOutputChannel(t *testing.T) {
	const text = "Выгодный заказ. 160 рублей."
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("model") != "gpt://folder/speech-realtime-max-tts-live/latest" || r.Header.Get("Authorization") != "Api-Key private" {
			t.Error("wrong TTS model or authentication")
		}
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer c.CloseNow()
		for i := 0; i < 4; i++ {
			_, data, err := c.Read(r.Context())
			if err != nil {
				t.Error(err)
				return
			}
			var event map[string]any
			_ = json.Unmarshal(data, &event)
			if i == 0 {
				config := event["session"].(map[string]any)
				if len(config["tools"].([]any)) != 0 || config["prompt"].(map[string]any)["id"] != "saved-agent" {
					t.Error("saved agent or tool isolation missing")
				}
				if !strings.Contains(config["instructions"].(string), "служебной озвучки") {
					t.Error("missing output mode")
				}
			}
			if i < 2 {
				_ = c.Write(r.Context(), websocket.MessageText, []byte(`{"type":"session.updated"}`))
			}
			if i == 2 {
				item := event["item"].(map[string]any)
				content := item["content"].([]any)
				var script map[string]string
				_ = json.Unmarshal([]byte(content[0].(map[string]any)["text"].(string)), &script)
				if script["text"] != text || script["type"] != "app_announcement" {
					t.Error("script or speech mode changed")
				}
			}
		}
		_ = c.Write(r.Context(), websocket.MessageText, []byte(`{"type":"response.output_audio.delta","delta":"ABA="}`))
		_ = c.Write(r.Context(), websocket.MessageText, []byte(`{"type":"response.output_audio_transcript.done","transcript":"Выгодный заказ. 160 рублей."}`))
		_ = c.Write(r.Context(), websocket.MessageText, []byte(`{"type":"response.done","response":{"status":"completed"}}`))
	}))
	defer provider.Close()
	s := &YandexRealtime{endpoint: "ws" + strings.TrimPrefix(provider.URL, "http"), folder: "folder", key: "private", model: "speech-realtime-max-tts-live/latest", prompt: "saved-agent", voice: "denis", role: "casual"}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var events []map[string]any
	s.deliverSpeech(ctx, ctx, "request1", text, func(_ context.Context, data []byte) error {
		var e map[string]any
		_ = json.Unmarshal(data, &e)
		events = append(events, e)
		return nil
	})
	if len(events) != 4 {
		t.Fatalf("unexpected events: %#v", events)
	}
	response := events[0]["response"].(map[string]any)
	if response["metadata"].(map[string]any)["request_id"] != "request1" {
		t.Fatal("missing correlation")
	}
	if events[1]["response_id"] != "request1" || events[1]["delta"] != "ABA=" {
		t.Fatal("missing correlated PCM")
	}
	if events[2]["transcript"] != text || events[2]["text_source"] != "provider_transcript" {
		t.Fatal("missing synthesis source")
	}
	if events[3]["response"].(map[string]any)["status"] != "completed" {
		t.Fatal("not completed")
	}
}

func TestYandexCancelledSpeechDoesNotCloseParent(t *testing.T) {
	parent, stop := context.WithTimeout(context.Background(), time.Second)
	defer stop()
	ctx, cancel := context.WithCancel(parent)
	cancel()
	s := &YandexRealtime{endpoint: "ws://127.0.0.1:1", folder: "folder"}
	var last map[string]any
	s.deliverSpeech(parent, ctx, "cancelled", "Ответ", func(writeCtx context.Context, data []byte) error {
		if writeCtx.Err() != nil {
			t.Fatal("TTS cancellation reached browser write context")
		}
		_ = json.Unmarshal(data, &last)
		return nil
	})
	if parent.Err() != nil {
		t.Fatal("microphone parent cancelled")
	}
	if last["response"].(map[string]any)["status"] != "cancelled" {
		t.Fatal("missing cancellation status")
	}
}
