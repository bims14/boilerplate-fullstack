package app

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"boilerplate/internal/modules/agent"
	"boilerplate/internal/modules/ai"
	"boilerplate/internal/modules/appeals"
	"boilerplate/internal/modules/audit"
	"boilerplate/internal/modules/auth"
	"boilerplate/internal/modules/drivee"
	"boilerplate/internal/modules/files"
	"boilerplate/internal/modules/items"
	"boilerplate/internal/modules/jobs"
	"boilerplate/internal/modules/mcp"
	"boilerplate/internal/modules/permissions"
	"boilerplate/internal/modules/rag"
	"boilerplate/internal/modules/simulation"
	"boilerplate/internal/modules/users"
	"boilerplate/internal/platform/httpx"
	mw "boilerplate/internal/platform/middleware"
	"boilerplate/internal/shared/apperr"
)

type handlers struct {
	drivee      *drivee.Handler
	auth        *auth.Handler
	users       *users.Handler
	permissions *permissions.Handler
	audit       *audit.Handler
	items       *items.Handler
	files       *files.Handler
	jobs        *jobs.Handler
	ai          *ai.Handler
	mcp         *mcp.Handler
	rag         *rag.Handler
	agent       *agent.Handler
	appeals     *appeals.Handler
}

func (a *App) buildHandlers() {
	a.handlers = handlers{
		auth: auth.NewHandler(a.Auth, auth.CookieOptions{Secure: a.Cfg.CookieSecure, SameSite: a.Cfg.CookieSameSite,
			Domain: a.Cfg.CookieDomain, AllowedOrigins: a.Cfg.CORSOrigins}),
		drivee:      drivee.NewHandler(a.Pool, a.AI),
		users:       users.NewHandler(a.Users),
		permissions: permissions.NewHandler(a.Permissions),
		audit:       audit.NewHandler(a.Audit),
		items:       items.NewHandler(a.Items),
		files:       files.NewHandler(a.Files),
		jobs:        jobs.NewHandler(a.Jobs, a.SSE),
		agent:       agent.NewHandler(a.Agent, a.SSE),
		appeals:     appeals.NewHandler(a.Appeals),
	}
	a.buildAIHandlers()
}

// limit builds a per-minute rate limit middleware for a scope.
func (a *App) limit(scope string, perMin int, key mw.KeyFunc) func(http.Handler) http.Handler {
	return mw.RateLimit(a.Limiter, a.Metrics, scope, perMin, time.Minute, key)
}

// Router builds the HTTP handler with the full middleware chain.
func (a *App) Router() http.Handler {
	cfg := a.Cfg
	h := a.handlers
	r := chi.NewRouter()
	r.Use(mw.RequestMeta(cfg.TrustedProxies))
	r.Use(mw.Recover)
	r.Use(mw.Observe(a.Metrics))
	r.Use(mw.SecurityHeaders(cfg.CookieSecure))
	r.Use(mw.CORS(cfg.CORSOrigins))

	r.Get("/healthz", a.Health.Live)
	r.Get("/readyz", a.Health.Ready)
	r.Handle("/metrics", a.Metrics.Handler())

	r.NotFound(func(w http.ResponseWriter, r *http.Request) {
		httpx.Error(w, r, apperr.New(http.StatusNotFound, "not_found", "route not found"))
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		httpx.Error(w, r, apperr.New(http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed"))
	})

	authn := mw.Auth(a.Tokens, a.Permissions)
	perUser := a.limit("user", cfg.Limits.UserPerMin, mw.ByUser)
	authLimit := a.limit("auth", cfg.Limits.AuthPerMin, mw.ByIP)
	uploadLimit := a.limit("upload", cfg.Limits.UploadPerMin, mw.ByUser)

	r.Route("/api/v1", func(api chi.Router) {
		api.Use(mw.BodyLimit(cfg.Limits.BodyLimit, cfg.FilesMaxSize+(1<<20)))
		api.Use(a.limit("ip", cfg.Limits.GlobalIPPerMin, mw.ByIP))
		// WebSocket sessions must live outside the regular request timeout.
		yandex := simulation.NewYandexRealtime()
		api.Get("/simulation/yandex", yandex.Status)
		api.Get("/simulation/yandex/realtime", yandex.ServeHTTP)
		if cfg.Env == "local" {
			api.Post("/simulation/yandex/ticket", yandex.Ticket)
		} else {
			api.With(authn, perUser).Post("/simulation/yandex/ticket", yandex.Ticket)
		}

		// Regular request/response endpoints: load shedding + timeout.
		api.Group(func(r chi.Router) {
			r.Use(mw.LoadShed(cfg.Limits.MaxInFlight, a.Metrics))
			r.Use(mw.Timeout(cfg.Limits.RequestTimeout))
			h.auth.PublicRoutes(r, authLimit)
			drivee.GuestRoutes(r)
			r.Get("/simulation/dataset", simulation.NewHandler(simulation.DataDir()))
			r.Post("/simulation/commands", simulation.Command)
			speech := simulation.NewSpeechServer()
			voice := simulation.NewVoiceAPI()
			r.Get("/simulation/speech", speech.ServeHTTP)
			if cfg.Env == "local" {
				r.Post("/simulation/speech", speech.ServeHTTP)
				r.Post("/simulation/transcriptions", speech.Transcribe)
				r.Post("/simulation/voice/offers", voice.Offers)
				r.Delete("/simulation/voice/offers", voice.Offers)
				r.Post("/simulation/voice/commands", voice.Commands)
			} else {
				r.With(authn, perUser).Post("/simulation/speech", speech.ServeHTTP)
				r.With(authn, perUser).Post("/simulation/transcriptions", speech.Transcribe)
				r.With(authn, perUser).Post("/simulation/voice/offers", voice.Offers)
				r.With(authn, perUser).Delete("/simulation/voice/offers", voice.Offers)
				r.With(authn, perUser).Post("/simulation/voice/commands", voice.Commands)
			}
			experiments := simulation.NewExperimentAPI(simulation.DataDir())
			r.Get("/simulation/experiments/shifts", experiments.ServeHTTP)
			r.Get("/simulation/experiments/scenario", experiments.ServeHTTP)
			r.Group(func(r chi.Router) {
				r.Use(authn, perUser)
				h.auth.Routes(r)
				h.users.Routes(r)
				h.permissions.Routes(r)
				h.audit.Routes(r)
				h.items.Routes(r)
				h.appeals.Routes(r)
				h.drivee.Routes(r, uploadLimit, a.limit("drivee-speech", 60, mw.ByUser))
				a.appealTracesRoutes(r)
				h.files.Routes(r, uploadLimit)
				h.jobs.Routes(r)
				a.aiRoutes(r, uploadLimit)
				a.agentRoutes(r)
			})
		})

		// Long-lived SSE streams: no timeout, capped per user instead.
		api.Group(func(r chi.Router) {
			r.Use(authn, perUser)
			h.jobs.StreamRoutes(r)
			a.aiStreamRoutes(r)
			a.agentStreamRoutes(r)
		})
	})
	return r
}
