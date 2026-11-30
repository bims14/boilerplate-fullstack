package simulation

import (
	"bytes"
	"encoding/binary"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type voiceTransport func(*http.Request) (*http.Response, error)

func (f voiceTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func commandWAV() []byte {
	b := make([]byte, 32044)
	copy(b, "RIFF")
	binary.LittleEndian.PutUint32(b[4:], uint32(len(b)-8))
	copy(b[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(b[16:], 16)
	binary.LittleEndian.PutUint16(b[20:], 1)
	binary.LittleEndian.PutUint16(b[22:], 1)
	binary.LittleEndian.PutUint32(b[24:], 16000)
	binary.LittleEndian.PutUint32(b[28:], 32000)
	binary.LittleEndian.PutUint16(b[32:], 2)
	binary.LittleEndian.PutUint16(b[34:], 16)
	copy(b[36:], "data")
	binary.LittleEndian.PutUint32(b[40:], 32000)
	for i := 44; i < len(b); i += 2 {
		binary.LittleEndian.PutUint16(b[i:], 3000)
	}
	return b
}
func transcriptionRequest(audio []byte, model string) *http.Request {
	var b bytes.Buffer
	form := multipart.NewWriter(&b)
	_ = form.WriteField("model", model)
	part, _ := form.CreateFormFile("file", "ignored.wav")
	_, _ = part.Write(audio)
	_ = form.Close()
	r := httptest.NewRequest("POST", "/", &b)
	r.Header.Set("Content-Type", form.FormDataContentType())
	return r
}
func TestTranscriptionWAVAndRouterContract(t *testing.T) {
	s := NewSpeechServer()
	s.key = "private-key"
	calls := 0
	s.client = &http.Client{Transport: voiceTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.Path != "/api/v1/audio/transcriptions" || r.Header.Get("Authorization") != "Bearer private-key" {
			t.Fatal("invalid upstream routing")
		}
		if err := r.ParseMultipartForm(450 << 10); err != nil {
			t.Fatal(err)
		}
		defer func() { _ = r.MultipartForm.RemoveAll() }()
		if r.FormValue("language") != "ru" || r.FormValue("model") != "openai/gpt-4o-mini-transcribe" {
			t.Fatal("wrong transcription options")
		}
		file, header, err := r.FormFile("file")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = file.Close() }()
		audio, _ := io.ReadAll(file)
		if header.Filename != "command.wav" || !bytes.Equal(audio, commandWAV()) {
			t.Fatal("invalid audio forwarding")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"text":"Дима, бери"}`))}, nil
	})}
	w := httptest.NewRecorder()
	s.Transcribe(w, transcriptionRequest(commandWAV(), "openai/gpt-4o-mini-transcribe"))
	var result struct {
		Text string `json:"text"`
	}
	decodeVoiceTest(t, w.Body.Bytes(), &result)
	if w.Code != 200 || result.Text != "Дима, бери" || calls != 1 || strings.Contains(w.Body.String(), s.key) {
		t.Fatal(w.Code, w.Body.String())
	}
}
func TestTranscriptionRejectsSilenceCorruptionAndUnknownModel(t *testing.T) {
	s := NewSpeechServer()
	s.key = "test"
	s.client = &http.Client{Transport: voiceTransport(func(*http.Request) (*http.Response, error) { t.Fatal("invalid input billed upstream"); return nil, nil })}
	silent := commandWAV()
	clear(silent[44:])
	wrongRate := commandWAV()
	binary.LittleEndian.PutUint32(wrongRate[24:], 48000)
	for _, tc := range []struct {
		audio []byte
		model string
	}{
		{silent, ""}, {wrongRate, ""}, {[]byte("not a WAV"), ""}, {commandWAV(), "untrusted/model"},
	} {
		w := httptest.NewRecorder()
		s.Transcribe(w, transcriptionRequest(tc.audio, tc.model))
		if w.Code != 400 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
}

func TestVoiceWAVLongPhraseAndSafetyBound(t *testing.T) {
	for _, seconds := range []int{20, 60, 62, 63} {
		b := make([]byte, 44+seconds*32000)
		copy(b, commandWAV()[:44])
		binary.LittleEndian.PutUint32(b[4:], uint32(len(b)-8))
		binary.LittleEndian.PutUint32(b[40:], uint32(len(b)-44))
		for i := 44; i < len(b); i += 2 {
			binary.LittleEndian.PutUint16(b[i:], 3000)
		}
		if validVoiceWAV(b) != (seconds <= 62) {
			t.Fatalf("invalid duration policy for %d seconds", seconds)
		}
	}
}

func TestTranscriptionDefaultAndAdditionalModel(t *testing.T) {
	for _, selected := range []string{"", "openai/gpt-4o-mini-transcribe", "openai/whisper-large-v3-turbo"} {
		t.Run(selected, func(t *testing.T) {
			server := NewSpeechServer()
			server.key = "test"
			expected := selected
			if expected == "" {
				expected = "openai/whisper-large-v3-turbo"
			}
			server.client = &http.Client{Transport: voiceTransport(func(r *http.Request) (*http.Response, error) {
				if err := r.ParseMultipartForm(2 << 20); err != nil {
					t.Fatal(err)
				}
				defer func() { _ = r.MultipartForm.RemoveAll() }()
				if r.FormValue("model") != expected || r.FormValue("language") != "ru" {
					t.Fatal("wrong STT model or language")
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"text":"Прими заказ"}`))}, nil
			})}
			w := httptest.NewRecorder()
			server.Transcribe(w, transcriptionRequest(commandWAV(), selected))
			if w.Code != 200 {
				t.Fatal(w.Code, w.Body.String())
			}
			var result struct {
				Model    string `json:"model"`
				Language string `json:"language"`
				AudioMS  int    `json:"audio_ms"`
			}
			decodeVoiceTest(t, w.Body.Bytes(), &result)
			if result.Model != expected || result.Language != "ru" || result.AudioMS != 1000 {
				t.Fatalf("incorrect STT metadata: %+v", result)
			}
		})
	}
}
