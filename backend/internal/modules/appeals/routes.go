package appeals

import (
	"github.com/go-chi/chi/v5"

	"boilerplate/internal/platform/httpx"
	"boilerplate/internal/platform/middleware"
)

// Routes expects an authenticated router. The route guard checks the base
// permission; the service checks ownership (own vs :any).
func (h *Handler) Routes(r chi.Router) {
	r.Route("/appeals", func(r chi.Router) {
		r.With(middleware.RequirePermission(PermRead)).Get("/", httpx.H(h.list))
		r.With(middleware.RequirePermission(PermRead)).Get("/stats", httpx.H(h.stats))
		r.With(middleware.RequirePermission(PermReadAny)).Post("/eval", httpx.H(h.eval))
		r.With(middleware.RequirePermission(PermRead)).Get("/{id}", httpx.H(h.get))
		r.With(middleware.RequirePermission(PermWrite)).Post("/", httpx.H(h.create))
		r.With(middleware.RequirePermission(PermWrite)).Patch("/{id}", httpx.H(h.update))
		r.With(middleware.RequirePermission(PermWrite)).Delete("/{id}", httpx.H(h.delete))
		r.With(middleware.RequirePermission(PermProcess)).Post("/{id}/process", httpx.H(h.process))
		r.With(middleware.RequirePermission(PermApprove)).Post("/{id}/approve", httpx.H(h.approve))
		r.With(middleware.RequirePermission(PermApprove)).Post("/{id}/reject", httpx.H(h.reject))
		r.With(middleware.RequirePermission(PermApprove)).Post("/{id}/export", httpx.H(h.export))
	})
}
