package app

import (
	"context"
	"net/http"

	"github.com/go-chi/chi/v5"

	"boilerplate/internal/modules/files"
	"boilerplate/internal/shared/perm"
)

// MCP and RAG wiring is added in stages 6-7.

func (a *App) wireMCPAndRAG(context.Context, files.Storage) error { return nil }

func (a *App) mcpAndRAGPermissions() []perm.Def { return nil }

func (a *App) runMCPBackground(context.Context, func(func(context.Context))) {}

func (a *App) registerMCPAndRAGHealth() {}

func (a *App) buildMCPAndRAGHandlers() {}

func (a *App) mcpAndRAGRoutes(chi.Router, func(http.Handler) http.Handler) {}
