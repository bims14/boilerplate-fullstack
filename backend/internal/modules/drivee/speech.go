package drivee

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"strings"
	"time"

	"boilerplate/internal/shared/apperr"
)

type speechAPI struct {
	base, key, asr, tts, voice string
	client                     *http.Client
}

func speechFromEnv() speechAPI {
	option := func(key, fallback string) string {
		if v := os.Getenv(key); v != "" {
			return v
		}
		return fallback
	}
	return speechAPI{
		strings.TrimRight(os.Getenv("DRIVEE_SPEECH_URL"), "/"), os.Getenv("DRIVEE_SPEECH_KEY"),
		option("DRIVEE_ASR_MODEL", "openai/whisper-large-v3-turbo"), option("DRIVEE_TTS_MODEL", "tts-1"), option("DRIVEE_TTS_VOICE", "alloy"),
		&http.Client{Timeout: 20 * time.Second},
	}
}

func (s speechAPI) post(ctx context.Context, path, kind string, body io.Reader) (io.ReadCloser, error) {
	if s.base == "" {
		return nil, apperr.Unavailable("speech_not_configured", "set DRIVEE_SPEECH_URL")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.base+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", kind)
	if s.key != "" {
		req.Header.Set("Authorization", "Bearer "+s.key)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, apperr.Unavailable("speech_unavailable", "speech provider unavailable")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		resp.Body.Close()
		return nil, apperr.Unavailable("speech_provider_error", "speech provider returned "+resp.Status)
	}
	return resp.Body, nil
}

func (s speechAPI) transcribe(ctx context.Context, file io.Reader, name string) (string, error) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if err := form.WriteField("model", s.asr); err != nil {
		return "", err
	}
	if err := form.WriteField("language", "ru"); err != nil {
		return "", err
	}
	part, err := form.CreateFormFile("file", name)
	if err != nil {
		return "", err
	}
	if _, err = io.Copy(part, file); err != nil {
		return "", err
	}
	if err = form.Close(); err != nil {
		return "", err
	}
	resp, err := s.post(ctx, "/audio/transcriptions", form.FormDataContentType(), &body)
	if err != nil {
		return "", err
	}
	defer resp.Close()
	var result struct {
		Text string
	}
	if err := json.NewDecoder(io.LimitReader(resp, 64<<10)).Decode(&result); err != nil {
		return "", apperr.Unavailable("invalid_transcript", "invalid transcription response")
	}
	return strings.TrimSpace(result.Text), nil
}

func (s speechAPI) synthesize(ctx context.Context, text string) (io.ReadCloser, error) {
	body, err := json.Marshal(map[string]string{"model": s.tts, "voice": s.voice, "input": text, "response_format": "mp3"})
	if err != nil {
		return nil, err
	}
	return s.post(ctx, "/audio/speech", "application/json", bytes.NewReader(body))
}
