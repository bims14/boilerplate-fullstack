// Command sandbox serves the simulation dataset without Postgres, Redis or authentication.
package main

import (
	"boilerplate/internal/modules/simulation"
	"context"
	"errors"
	"github.com/joho/godotenv"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	_ = godotenv.Load()
	_ = godotenv.Load("backend/.env")
	addr := os.Getenv("HTTP_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	mux := http.NewServeMux()
	mux.Handle("/api/v1/simulation/speech", simulation.NewSpeechServer())
	experiments := simulation.NewExperimentAPI(simulation.DataDir())
	mux.Handle("GET /api/v1/simulation/experiments/shifts", experiments)
	mux.Handle("GET /api/v1/simulation/experiments/scenario", experiments)
	mux.HandleFunc("GET /api/v1/simulation/dataset", simulation.NewHandler(simulation.DataDir()))
	mux.HandleFunc("POST /api/v1/simulation/commands", simulation.Command)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	server := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second}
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
