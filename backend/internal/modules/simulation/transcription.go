package simulation

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"strings"
	"time"
)

// Transcribe accepts only the bounded PCM WAV format produced by the local VAD.
// No filename, URL, provider key or arbitrary model from the browser is forwarded.
func (s *SpeechServer) Transcribe(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, message string) {
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": message})
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		fail(400, "Ожидается WAV до 62 секунд")
		return
	}
	defer func() { _ = r.MultipartForm.RemoveAll() }()
	model := r.FormValue("model")
	if model == "" {
		model = "openai/whisper-large-v3-turbo"
	}
	if model != "openai/whisper-large-v3-turbo" && model != "openai/gpt-4o-mini-transcribe" {
		fail(400, "Неизвестная модель распознавания")
		return
	}
	file, _, err := r.FormFile("file")
	if err != nil {
		fail(400, "Отсутствует аудиофайл")
		return
	}
	defer func() { _ = file.Close() }()
	audio, err := io.ReadAll(io.LimitReader(file, 1984045))
	if err != nil || !validVoiceWAV(audio) {
		fail(400, "Нужен WAV PCM16 mono 16000 Hz, от 0,25 до 62 секунд")
		return
	}
	if s.key == "" {
		fail(503, "Не настроен ключ DRIVEE_SPEECH_KEY или AI_API_KEY")
		return
	}
	s.mu.Lock()
	if time.Since(s.sttWindow) >= time.Minute {
		s.sttWindow, s.sttCalls = time.Now(), 0
	}
	limited := s.sttCalls >= 20
	if !limited {
		s.sttCalls++
	}
	s.mu.Unlock()
	if limited {
		fail(429, "Лимит распознавания: 20 реплик в минуту")
		return
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	_ = form.WriteField("model", model)
	_ = form.WriteField("language", "ru")
	_ = form.WriteField("response_format", "json")
	part, _ := form.CreateFormFile("file", "command.wav")
	_, _ = part.Write(audio)
	_ = form.Close()
	upstream, err := http.NewRequestWithContext(r.Context(), "POST", strings.TrimRight(s.base, "/")+"/audio/transcriptions", &body)
	if err != nil {
		fail(503, "Неверный URL распознавания")
		return
	}
	upstream.Header.Set("Authorization", "Bearer "+s.key)
	upstream.Header.Set("Content-Type", form.FormDataContentType())
	start := time.Now()
	resp, err := s.client.Do(upstream)
	if err != nil {
		fail(502, "Сервис распознавания недоступен")
		return
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		fail(502, "Провайдер распознавания вернул ошибку")
		return
	}
	var result struct {
		Text string `json:"text"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&result) != nil || len(result.Text) > 4000 {
		fail(502, "Некорректный ответ распознавания")
		return
	}
	ms := time.Since(start).Milliseconds()
	slog.Info("voice_stt", "model", model, "duration_ms", ms, "audio_ms", (len(audio)-44)/32)
	_ = json.NewEncoder(w).Encode(map[string]any{"text": strings.TrimSpace(result.Text), "stt_ms": ms, "model": model, "language": "ru", "audio_ms": (len(audio) - 44) / 32})
}

func validVoiceWAV(b []byte) bool {
	if len(b) < 8044 || len(b) > 1984044 || (len(b)-44)%2 != 0 {
		return false
	}
	u16, u32 := binary.LittleEndian.Uint16, binary.LittleEndian.Uint32
	if string(b[:4]) != "RIFF" || string(b[8:16]) != "WAVEfmt " || string(b[36:40]) != "data" ||
		u32(b[4:]) != uint32(len(b)-8) || u32(b[16:]) != 16 || u16(b[20:]) != 1 ||
		u16(b[22:]) != 1 || u32(b[24:]) != 16000 || u32(b[28:]) != 32000 ||
		u16(b[32:]) != 2 || u16(b[34:]) != 16 || u32(b[40:]) != uint32(len(b)-44) {
		return false
	}
	var energy float64
	for i := 44; i < len(b); i += 2 {
		v := float64(int16(u16(b[i:]))) / 32768
		energy += v * v
	}
	return energy/float64((len(b)-44)/2) >= 0.000009
}
