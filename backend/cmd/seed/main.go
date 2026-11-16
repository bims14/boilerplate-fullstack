// Command seed applies migrations, syncs the permission catalog and creates
// the local development users. Usage: seed [-migrate-only]
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"time"

	"boilerplate/internal/app"
	"boilerplate/internal/platform/config"
	"boilerplate/internal/platform/logger"
)

func main() {
	migrateOnly := flag.Bool("migrate-only", false, "apply migrations and sync permissions without seeding users")
	flag.Parse()
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, "fatal:", err)
		os.Exit(1)
	}
	logger.New(cfg.LogLevel, "seed")
	cfg.AutoMigrate = true
	cfg.SeedDevUsers = !*migrateOnly && cfg.IsLocal()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	a, err := app.New(ctx, cfg)
	if err != nil {
		fmt.Fprintln(os.Stderr, "fatal:", err)
		os.Exit(1)
	}
	a.Close()
	if cfg.SeedDevUsers {
		fmt.Printf("done: migrations applied, dev users: %s, %s (passwords in internal/app/app.go)\n", app.DevAdminEmail, app.DevUserEmail)
	} else {
		fmt.Println("done: migrations applied")
	}
}
