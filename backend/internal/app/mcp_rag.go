package app

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"boilerplate/internal/modules/files"
	"boilerplate/internal/modules/health"
	"boilerplate/internal/modules/mcp"
	"boilerplate/internal/shared/perm"
)

// wireMCPAndRAG connects MCP servers from mcp.json (RAG is added in stage 7).
func (a *App) wireMCPAndRAG(_ context.Context, _ files.Storage) error {
	servers, err := mcp.Load(a.Cfg.MCPConfigPath)
	if err != nil {
		return fmt.Errorf("MCP_CONFIG: %w", err)
	}
	a.MCP = mcp.NewService(servers, a.Tools, a.Audit, a.Metrics)
	return nil
}

func (a *App) mcpAndRAGPermissions() []perm.Def {
	return append([]perm.Def{}, mcp.Permissions...)
}

// runMCPBackground keeps MCP connections alive; a dead server never blocks startup.
func (a *App) runMCPBackground(ctx context.Context, run func(func(context.Context))) {
	run(a.MCP.Run)
}

func (a *App) registerMCPAndRAGHealth() {
	a.Health.Add("mcp", false, func(context.Context) health.Result {
		res := health.OK()
		if down := a.MCP.Unhealthy(); len(down) > 0 {
			res = health.Degraded("not connected: " + strings.Join(down, ", "))
		}
		res.Details = a.MCP.Servers()
		return res
	})
}

func (a *App) buildMCPAndRAGHandlers() {
	a.handlers.mcp = mcp.NewHandler(a.MCP)
}

func (a *App) mcpAndRAGRoutes(r chi.Router, _ func(http.Handler) http.Handler) {
	a.handlers.mcp.Routes(r)
}
