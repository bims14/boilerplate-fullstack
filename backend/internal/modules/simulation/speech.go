package simulation

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// SpeechServer is the local voice-lab TTS proxy. API keys never reach the browser.
// Identical concurrent requests share a result; bounded audio caching removes TTS
// generation from the playback path after prewarming.
type SpeechServer struct {
	base, key, model, voice string
	client                  *http.Client
	mu                      sync.Mutex
	cache                   map[string][]byte
	pending                 map[string]chan struct{}
	last                    time.Time
	calls                   int
	sttWindow               time.Time
	sttCalls                int
}

func NewSpeechServer() *SpeechServer {
	env := func(k, fallback string) string {
		if v := os.Getenv(k); v != "" {
			return v
		}
		return fallback
	}
	return &SpeechServer{base: env("DRIVEE_SPEECH_URL", "https://routerai.ru/api/v1"), key: env("DRIVEE_SPEECH_KEY", os.Getenv("AI_API_KEY")), model: env("DRIVEE_TTS_MODEL", "elevenlabs/eleven-flash-v2.5"), voice: env("DRIVEE_TTS_VOICE", "george"), client: &http.Client{Timeout: 15 * time.Second}, cache: map[string][]byte{}, pending: map[string]chan struct{}{}}
}
func (s *SpeechServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, message string) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(map[string]string{"error": message})
	}
	if r.Method == http.MethodGet {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"configured": s.key != "", "model": s.model, "voice": s.voice})
		return
	}
	var req struct {
		Text  string `json:"text"`
		Model string `json:"model"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil || strings.TrimSpace(req.Text) == "" || len([]rune(req.Text)) > 700 {
		fail(400, "Ожидается текст длиной 1–700 символов")
		return
	}
	model, voice, format, contentType := s.model, s.voice, "mp3", "audio/mpeg"
	if req.Model != "" {
		model = req.Model
		switch model {
		case "google/gemini-3.1-flash-tts-preview":
			voice, format, contentType = "Kore", "pcm", "audio/wav"
		case "microsoft/mai-voice-2.1-flash":
			voice = "ru-RU-Lev:MAI-Voice-2.1-Flash"
		case "x-ai/grok-voice-tts-1.0":
			voice = "eve"
		default:
			fail(400, "Неизвестная модель озвучки")
			return
		}
	}
	if s.key == "" {
		fail(503, "Не настроен ключ DRIVEE_SPEECH_KEY или AI_API_KEY")
		return
	}
	sum := sha256.Sum256([]byte(model + "|" + voice + "|" + format + "|" + req.Text))
	key := hex.EncodeToString(sum[:])
	for {
		s.mu.Lock()
		if audio := s.cache[key]; audio != nil {
			s.mu.Unlock()
			w.Header().Set("Content-Type", contentType)
			w.Header().Set("X-Speech-Cache", "hit")
			w.Write(audio)
			return
		}
		if wait := s.pending[key]; wait != nil {
			s.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-r.Context().Done():
				return
			}
		}
		if time.Since(s.last) > time.Minute {
			s.last = time.Now()
			s.calls = 0
		}
		if s.calls >= 24 {
			s.mu.Unlock()
			fail(429, "Лимит новых реплик: 24 в минуту. Повторите позже.")
			return
		}
		s.calls++
		done := make(chan struct{})
		s.pending[key] = done
		s.mu.Unlock()
		defer func() { s.mu.Lock(); delete(s.pending, key); close(done); s.mu.Unlock() }()
		break
	}
	body, _ := json.Marshal(map[string]string{"model": model, "voice": voice, "input": req.Text, "response_format": format})
	upstream, err := http.NewRequestWithContext(r.Context(), http.MethodPost, strings.TrimRight(s.base, "/")+"/audio/speech", bytes.NewReader(body))
	if err != nil {
		fail(503, "Неверный URL озвучки")
		return
	}
	upstream.Header.Set("Authorization", "Bearer "+s.key)
	upstream.Header.Set("Content-Type", "application/json")
	start := time.Now()
	resp, err := s.client.Do(upstream)
	if err != nil {
		fail(502, "Сервис озвучки недоступен")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		fail(502, "Провайдер озвучки вернул ошибку. Проверьте ключ и баланс.")
		return
	}
	maxAudioBytes := 1 << 20
	if format == "pcm" {
		maxAudioBytes = 4 << 20
	}
	audio, err := io.ReadAll(io.LimitReader(resp.Body, int64(maxAudioBytes)+1))
	if err != nil || len(audio) == 0 || len(audio) > maxAudioBytes {
		fail(502, "Некорректный ответ озвучки")
		return
	}
	if format == "pcm" {
		// Gemini returns raw signed 16-bit little-endian mono PCM at 24 kHz.
		// Add a WAV header so HTMLAudioElement can decode the response.
		header := make([]byte, 44)
		copy(header, "RIFF")
		binary.LittleEndian.PutUint32(header[4:], uint32(36+len(audio)))
		copy(header[8:], "WAVEfmt ")
		binary.LittleEndian.PutUint32(header[16:], 16)
		binary.LittleEndian.PutUint16(header[20:], 1)
		binary.LittleEndian.PutUint16(header[22:], 1)
		binary.LittleEndian.PutUint32(header[24:], 24000)
		binary.LittleEndian.PutUint32(header[28:], 48000)
		binary.LittleEndian.PutUint16(header[32:], 2)
		binary.LittleEndian.PutUint16(header[34:], 16)
		copy(header[36:], "data")
		binary.LittleEndian.PutUint32(header[40:], uint32(len(audio)))
		audio = append(header, audio...)
	}
	s.mu.Lock()
	if len(s.cache) >= 64 {
		s.cache = map[string][]byte{}
	}
	s.cache[key] = audio
	s.mu.Unlock()
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Speech-Cache", "miss")
	w.Header().Set("Server-Timing", "tts;dur="+strconv.FormatInt(time.Since(start).Milliseconds(), 10))
	w.Write(audio)
}
