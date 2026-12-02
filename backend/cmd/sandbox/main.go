// Command sandbox serves the simulation dataset without Postgres, Redis or authentication.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/joho/godotenv"

	"boilerplate/internal/modules/drivee"
	"boilerplate/internal/modules/simulation"
)

func main() {
	_ = godotenv.Load()
	_ = godotenv.Load("backend/.env")
	addr := os.Getenv("HTTP_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	server := &http.Server{Addr: addr, Handler: newMux(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	log.Printf("sandbox API listening on %s; CSV: %s", addr, simulation.DataDir())
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

func newMux() *http.ServeMux {
	mux := http.NewServeMux()
	replays := chi.NewRouter()
	drivee.GuestRoutes(replays)
	mux.Handle("/api/v1/drivee/replay/", http.StripPrefix("/api/v1", replays))
	speech := simulation.NewSpeechServer()
	voice := simulation.NewVoiceAPI()
	yandex := simulation.NewYandexRealtime()
	mux.HandleFunc("GET /api/v1/simulation/yandex", yandex.Status)
	mux.HandleFunc("POST /api/v1/simulation/yandex/ticket", yandex.Ticket)
	mux.Handle("GET /api/v1/simulation/yandex/realtime", yandex)
	mux.Handle("/api/v1/simulation/speech", speech)
	mux.HandleFunc("POST /api/v1/simulation/transcriptions", speech.Transcribe)
	mux.HandleFunc("POST /api/v1/simulation/voice/offers", voice.Offers)
	mux.HandleFunc("DELETE /api/v1/simulation/voice/offers", voice.Offers)
	mux.HandleFunc("POST /api/v1/simulation/voice/commands", voice.Commands)
	experiments := simulation.NewExperimentAPI(simulation.DataDir())
	mux.Handle("GET /api/v1/simulation/experiments/shifts", experiments)
	mux.Handle("GET /api/v1/simulation/experiments/scenario", experiments)
	mux.HandleFunc("GET /api/v1/simulation/dataset", simulation.NewHandler(simulation.DataDir()))
	mux.HandleFunc("POST /api/v1/simulation/commands", simulation.Command)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("ok")) })
	return mux
}
