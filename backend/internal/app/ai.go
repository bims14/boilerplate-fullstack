package app

import (
	"context"
	"net/http"

	"github.com/go-chi/chi/v5"

	"boilerplate/internal/modules/files"
	"boilerplate/internal/shared/perm"
)

// AI, MCP and RAG wiring is added in stages 5-7.

func (a *App) wireAI(context.Context, files.Storage) error { return nil }

func (a *App) aiPermissions() []perm.Def { return nil }

func (a *App) runAIBackground(context.Context, func(func(context.Context))) {}

func (a *App) registerAIHealth() {}

func (a *App) buildAIHandlers() {}

func (a *App) aiRoutes(chi.Router, func(http.Handler) http.Handler) {}

func (a *App) aiStreamRoutes(chi.Router) {}
